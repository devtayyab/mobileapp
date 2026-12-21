-- ============================================================================
-- Business accounts are approved by an admin; variation stock stays truthful
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
-- Run AFTER 20261222000000_product_variants_and_role_guard.sql.
--
--   1. Wholesale prices are for registered AND approved business accounts.
--      Choosing "Business" at sign-up, or registering a company later, now
--      files a request: the account stays a personal (customer) account until
--      an admin approves it. Only then does its role become `b2b`, which is
--      what every price, minimum and visibility rule already keys on, so
--      no other rule changes.
--      Business accounts that exist today are treated as approved.
--   2. A product with variations always shows the total of its variations as
--      its stock, whatever tries to write the product's stock directly (bulk
--      edit, CSV import, an older app version).

-- ────────────────────────────────────────────────────────────────────────────
-- 1. Approval of business accounts
-- ────────────────────────────────────────────────────────────────────────────
--   NULL      never asked for a business account
--   pending   asked, waiting for an admin
--   approved  role is b2b
--   rejected  an admin declined; the account stays personal and may ask again

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS business_status text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS business_requested_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS business_reviewed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_business_status_valid') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_business_status_valid
      CHECK (business_status IS NULL OR business_status IN ('pending', 'approved', 'rejected'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_profiles_business_pending
  ON public.profiles (business_requested_at)
  WHERE business_status = 'pending';

-- Replaces the guard from 20261222: same protection against self-promotion,
-- plus the approval step for business accounts.
--
-- Who may make an account a business (b2b) account:
--   * an admin (admin panel, or admin_review_business_account below)
--   * the service key
--   * a server-side statement that sets business_status = 'approved' itself
-- Every other attempt — sign-up choosing "Business", upgrade_to_business_account,
-- a direct API call — becomes a pending request and the role is left alone.
CREATE OR REPLACE FUNCTION public.profiles_guard_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- Direct API calls run as these roles; server functions and the service
  -- key do not.
  v_client boolean := current_user IN ('authenticated', 'anon');
  v_admin boolean := false;
  v_old_role public.user_role := 'customer';
  v_becoming_business boolean;
BEGIN
  IF v_client THEN
    v_admin := public.is_admin();
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old_role := OLD.role;

    IF v_client AND NOT v_admin THEN
      -- The approval fields are never the account holder's to write.
      NEW.business_status := OLD.business_status;
      NEW.business_requested_at := OLD.business_requested_at;
      NEW.business_reviewed_at := OLD.business_reviewed_at;

      -- Nobody promotes themselves. Older app versions still write the role
      -- right after sign-up: supplier is honoured for the first 15 minutes
      -- (it has its own KYC approval); business becomes a request below.
      IF NEW.role IS DISTINCT FROM OLD.role
        AND NOT (OLD.role = 'customer' AND NEW.role = 'b2b')
        AND NOT (
          OLD.role = 'customer'
          AND NEW.role = 'supplier'
          AND OLD.created_at > now() - interval '15 minutes'
        )
      THEN
        NEW.role := OLD.role;
      END IF;
    END IF;
  ELSIF v_client AND NOT v_admin THEN
    NEW.business_status := NULL;
    NEW.business_reviewed_at := NULL;
  END IF;

  v_becoming_business := NEW.role = 'b2b' AND (TG_OP = 'INSERT' OR v_old_role <> 'b2b');

  IF v_becoming_business THEN
    IF v_admin
      OR current_user = 'service_role'
      OR (NOT v_client AND NEW.business_status = 'approved')
    THEN
      NEW.business_status := 'approved';
      NEW.business_reviewed_at := COALESCE(NEW.business_reviewed_at, now());
    ELSE
      NEW.role := v_old_role;
      -- Only a personal account can ask; an already pending request keeps its date.
      IF v_old_role = 'customer' THEN
        IF TG_OP = 'INSERT' OR OLD.business_status IS DISTINCT FROM 'pending' THEN
          NEW.business_requested_at := now();
        END IF;
        NEW.business_status := 'pending';
        NEW.business_reviewed_at := NULL;
      END IF;
    END IF;
  ELSIF NEW.role <> 'b2b' AND NEW.business_status = 'approved' THEN
    -- An account moved out of business is no longer an approved business.
    NEW.business_status := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_guard_role ON public.profiles;
CREATE TRIGGER profiles_guard_role
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.profiles_guard_role();

-- Today's business accounts keep their wholesale access.
UPDATE public.profiles
SET business_status = 'approved',
    business_reviewed_at = COALESCE(business_reviewed_at, now())
WHERE role = 'b2b' AND business_status IS DISTINCT FROM 'approved';

-- Approve or decline a request. Admin only.
CREATE OR REPLACE FUNCTION public.admin_review_business_account(
  p_user_id uuid,
  p_approve boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role public.user_role;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an admin can review business accounts';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found';
  END IF;

  IF v_role NOT IN ('customer', 'b2b') THEN
    RAISE EXCEPTION 'Only personal and business accounts can be reviewed here';
  END IF;

  IF p_approve THEN
    UPDATE public.profiles
    SET role = 'b2b',
        business_status = 'approved',
        business_reviewed_at = now(),
        updated_at = now()
    WHERE id = p_user_id;
  ELSE
    UPDATE public.profiles
    SET role = 'customer',
        business_status = 'rejected',
        business_reviewed_at = now(),
        updated_at = now()
    WHERE id = p_user_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_business_account(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_business_account(uuid, boolean) TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 2. A product's stock is the total of its variations
-- ────────────────────────────────────────────────────────────────────────────
-- Checkout takes stock from the variation, so a product-level figure written
-- from a list, a CSV file or an older app would only make the listing lie.

CREATE OR REPLACE FUNCTION public.products_keep_variant_total()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_total integer;
  v_count integer;
BEGIN
  SELECT COALESCE(sum(stock_quantity), 0)::integer, count(*)::integer
  INTO v_total, v_count
  FROM public.product_variants
  WHERE product_id = NEW.id AND is_active;

  IF v_count > 0 THEN
    NEW.stock_quantity := v_total;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_keep_variant_total ON public.products;
CREATE TRIGGER products_keep_variant_total
  BEFORE UPDATE OF stock_quantity ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.products_keep_variant_total();
