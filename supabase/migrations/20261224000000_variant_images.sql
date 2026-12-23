-- =============================================================================
-- An image for each product variation
-- =============================================================================
-- Run AFTER 20261223000000_business_account_approval.sql.
--
-- A supplier can give every variation its own picture. The product page shows
-- those pictures as the variation buttons, and the cart shows the picture of
-- the variation that was chosen.
--
-- The names of the two option groups ("Colour" and "Size" by default) are the
-- supplier's to choose, e.g. "Pattern" and "Capacity". They are stored with
-- the product in products.specifications -> 'option_labels', next to the lists
-- of values that already live there, so they need no column of their own.
--
-- Safe to run more than once.
-- =============================================================================

ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS image_url text;

COMMENT ON COLUMN public.product_variants.image_url IS
  'Picture of this variation; NULL = use the product''s pictures';
