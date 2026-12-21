-- ============================================================================
-- Close the old, browser-driven checkout
-- ============================================================================
-- NOT a regular migration, and deliberately kept out of supabase/migrations.
--
-- Run this by hand ONLY when BOTH are true:
--   1. the website build that uses checkout_begin / complete-checkout is live
--   2. the mobile app version that does the same is in the stores AND the
--      older versions are no longer in use
--
-- Until then older app versions still create orders from the device. Running
-- this early makes checkout fail for everyone still on them.
--
-- After running it, also set the secret  DISABLE_LEGACY_CHECKOUT=true  on the
-- `create-payment-intent` function, so it stops accepting an amount chosen by
-- the app.
--
-- Safe to run more than once.

-- Orders, their lines and payment records are written by the server only
-- (checkout_finalize). Row-level policies that allowed a buyer to insert them
-- no longer matter once the table privilege itself is gone.
REVOKE INSERT ON public.orders FROM anon, authenticated;
REVOKE INSERT ON public.order_items FROM anon, authenticated;
REVOKE INSERT ON public.payments FROM anon, authenticated;

-- This let any signed-in user reduce the stock of any product by any amount.
-- Stock now moves only inside the checkout functions.
REVOKE EXECUTE ON FUNCTION public.decrement_product_stock_safe(uuid, integer) FROM PUBLIC, anon, authenticated;

-- To undo (re-open the old checkout):
--   GRANT INSERT ON public.orders, public.order_items, public.payments TO authenticated;
--   GRANT EXECUTE ON FUNCTION public.decrement_product_stock_safe(uuid, integer) TO authenticated;
