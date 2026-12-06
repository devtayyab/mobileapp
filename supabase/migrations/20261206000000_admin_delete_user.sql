-- ============================================================================
-- Admins can delete a user from the admin panel
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
--
-- The admin panel had no way to remove a user: `delete_user()` only deletes the
-- caller's own account. This adds an admin-only RPC that removes any other
-- account. Deleting the auth user cascades to the profile, and from there to
-- the supplier row, products, cart, notifications, chats, tickets and reviews.
-- Orders are kept: `orders.user_id` and `order_items.supplier_id` become NULL.

CREATE OR REPLACE FUNCTION public.admin_delete_user(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can delete users';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'No user was specified';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot delete your own account from the admin panel';
  END IF;

  -- These two columns reference the user without ON DELETE, so a reviewer
  -- (an admin who approved KYC) could otherwise never be deleted.
  UPDATE public.kyc_documents SET reviewed_by = NULL WHERE reviewed_by = p_user_id;
  UPDATE public.suppliers SET reviewed_by = NULL WHERE reviewed_by = p_user_id;

  DELETE FROM auth.users WHERE id = p_user_id;

  -- A profile with no auth user behind it (left over from an earlier manual
  -- delete) is removed too, so it stops showing in the list.
  DELETE FROM public.profiles WHERE id = p_user_id;
EXCEPTION
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'This user still has linked records and cannot be deleted: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_user(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_delete_user(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(uuid) TO authenticated;
