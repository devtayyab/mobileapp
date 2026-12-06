-- ============================================================================
-- Sign-up works when "Confirm email" is turned on in Supabase Auth
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
--
-- Until now the apps signed the user up and then, using the session returned by
-- sign-up, wrote the chosen role / name / phone to `profiles` and created the
-- pending `suppliers` row. With "Confirm email" on, sign-up returns no session,
-- so those writes are rejected and every account ends up a plain customer.
--
-- The apps now send role, name and phone as sign-up metadata and this trigger
-- applies them, so the result is the same with confirmation on or off.
-- `admin` is never accepted from metadata.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  meta jsonb := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
  v_role public.user_role := 'customer';
  v_name text := NULLIF(btrim(meta->>'full_name'), '');
  v_phone text := NULLIF(btrim(meta->>'phone'), '');
BEGIN
  IF meta->>'role' IN ('b2b', 'supplier') THEN
    v_role := (meta->>'role')::public.user_role;
  END IF;

  INSERT INTO public.profiles (id, email, full_name, phone, role, created_at, updated_at)
  VALUES (NEW.id, COALESCE(NEW.email, ''), v_name, v_phone, v_role, now(), now())
  ON CONFLICT (id) DO NOTHING;

  -- Pending supplier row for the super admin's KYC review. Never allowed to
  -- block the sign-up itself.
  IF v_role = 'supplier' THEN
    BEGIN
      INSERT INTO public.suppliers
        (user_id, business_name, business_email, business_phone, kyc_status, is_active)
      SELECT NEW.id, COALESCE(v_name, NEW.email, 'Supplier'), NEW.email, v_phone, 'pending', false
      WHERE NOT EXISTS (SELECT 1 FROM public.suppliers WHERE user_id = NEW.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'handle_new_user: could not create supplier row: %', SQLERRM;
    END;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
