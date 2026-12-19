-- ============================================================================
-- Separate retail minimum order + customer -> business account upgrade
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
--
-- 1. `products.moq` has always been the WHOLESALE (B2B) minimum order quantity.
--    Suppliers also need a minimum for retail (B2C) buyers, which is usually a
--    different number. `b2c_moq` holds it; 1 means "no minimum".
--
-- 2. A signed-in retail customer who wants wholesale pricing had no way to get
--    it short of registering a second account. `upgrade_to_business_account`
--    turns the caller's own account into a business (B2B) account once they
--    supply their company details. It only ever moves customer -> b2b.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS b2c_moq integer NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_b2c_moq_positive'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_b2c_moq_positive CHECK (b2c_moq >= 1);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.upgrade_to_business_account(
  p_company_name text,
  p_tax_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company text := NULLIF(btrim(p_company_name), '');
  v_tax_id text := NULLIF(btrim(p_tax_id), '');
  v_role public.user_role;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  IF v_company IS NULL OR v_tax_id IS NULL THEN
    RAISE EXCEPTION 'Company name and tax / VAT number are required';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF v_role = 'b2b' THEN
    RETURN; -- already a business account
  END IF;

  IF v_role <> 'customer' THEN
    RAISE EXCEPTION 'Only customer accounts can be upgraded to a business account';
  END IF;

  UPDATE public.profiles
  SET role = 'b2b',
      company_name = v_company,
      tax_id = v_tax_id,
      updated_at = now()
  WHERE id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.upgrade_to_business_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upgrade_to_business_account(text, text) TO authenticated;
