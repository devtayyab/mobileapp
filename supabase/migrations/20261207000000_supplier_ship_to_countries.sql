-- ============================================================================
-- Suppliers choose where they ship: worldwide, or only selected countries
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
--
-- Until now every supplier implicitly shipped to every active country: with no
-- rate configured for a destination, checkout just fell back to the product's
-- own shipping cost. These two columns let a supplier restrict that.
--
--   ships_worldwide = true   -> ships to every active country (the default, so
--                               existing suppliers keep today's behaviour)
--   ships_worldwide = false  -> ships only to `ship_to_country_ids`
--
-- The supplier edits them from the Shipping Rates screen; checkout refuses an
-- order whose destination a supplier in the cart does not ship to.

ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS ships_worldwide boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ship_to_country_ids uuid[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.suppliers.ships_worldwide IS
  'true = ships to every active country; false = only to ship_to_country_ids';
COMMENT ON COLUMN public.suppliers.ship_to_country_ids IS
  'countries.id values the supplier ships to when ships_worldwide is false';
