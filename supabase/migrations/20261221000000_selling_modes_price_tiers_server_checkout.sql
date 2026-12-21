-- ============================================================================
-- Selling options per product, wholesale price levels, server-side checkout
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
-- Run AFTER 20261219000000_retail_moq_and_business_upgrade.sql.
--
-- Nothing here changes how the live apps behave today. It adds the structure
-- and the server functions the new checkout will use; the old client-side
-- checkout keeps working until the apps are switched over.
--
--   1. products.selling_mode      retail | wholesale | both, per product
--   2. product_price_tiers        quantity-based wholesale price levels
--   3. currency_rates             exchange rates held on the server
--   4. product_purchase_terms()   the ONE place that decides price + minimum
--   5. checkout_sessions          a priced, stock-reserving checkout snapshot
--   6. checkout_quote / checkout_begin / checkout_cancel / checkout_finalize
--   7. stock returns to the shelf when an unshipped order is cancelled

-- ────────────────────────────────────────────────────────────────────────────
-- 1. Selling option per product
-- ────────────────────────────────────────────────────────────────────────────
--   retail     sold singly to everyone at b2c_price, minimum b2c_moq
--   wholesale  sold in bulk at b2b_price / price levels, minimum moq
--   both       both of the above on the same listing, from one shared stock

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS selling_mode text;

-- A wholesale-only product has no retail price.
ALTER TABLE public.products ALTER COLUMN b2c_price DROP NOT NULL;

-- Existing listings keep behaving exactly as they do now: a product with a
-- wholesale price is sold both ways, one without is retail only.
UPDATE public.products
SET selling_mode = CASE WHEN b2b_price IS NOT NULL AND b2b_price > 0 THEN 'both' ELSE 'retail' END
WHERE selling_mode IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_selling_mode_valid') THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_selling_mode_valid
      CHECK (selling_mode IN ('retail', 'wholesale', 'both'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.products_apply_selling_mode()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- App versions released before this column existed never send it: work the
  -- option out from the prices they did send.
  IF NEW.selling_mode IS NULL THEN
    NEW.selling_mode := CASE
      WHEN NEW.b2c_price IS NULL THEN 'wholesale'
      WHEN NEW.b2b_price IS NULL THEN 'retail'
      ELSE 'both'
    END;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Same reason on edit: an older app adding or clearing the wholesale price
    -- (without touching the option) means the supplier switched it on or off.
    IF NEW.selling_mode = OLD.selling_mode THEN
      IF NEW.selling_mode = 'both' AND NEW.b2b_price IS NULL AND NEW.b2c_price IS NOT NULL THEN
        NEW.selling_mode := 'retail';
      ELSIF NEW.selling_mode = 'retail' AND NEW.b2b_price IS NOT NULL AND OLD.b2b_price IS NULL THEN
        NEW.selling_mode := 'both';
      END IF;
    END IF;
  END IF;

  IF NEW.selling_mode IN ('retail', 'both') AND (NEW.b2c_price IS NULL OR NEW.b2c_price <= 0) THEN
    RAISE EXCEPTION 'A retail price is required for a product sold at retail';
  END IF;

  IF NEW.selling_mode IN ('wholesale', 'both') AND (NEW.b2b_price IS NULL OR NEW.b2b_price <= 0) THEN
    RAISE EXCEPTION 'A wholesale price is required for a product sold wholesale';
  END IF;

  NEW.moq := GREATEST(COALESCE(NEW.moq, 1), 1);
  NEW.b2c_moq := GREATEST(COALESCE(NEW.b2c_moq, 1), 1);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_apply_selling_mode ON public.products;
CREATE TRIGGER products_apply_selling_mode
  BEFORE INSERT OR UPDATE OF selling_mode, b2c_price, b2b_price, moq, b2c_moq ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.products_apply_selling_mode();

ALTER TABLE public.products ALTER COLUMN selling_mode SET NOT NULL;

COMMENT ON COLUMN public.products.selling_mode IS
  'retail | wholesale | both — how this product is sold; chosen per product by the supplier';
COMMENT ON COLUMN public.products.moq IS 'Wholesale (B2B) minimum order quantity';
COMMENT ON COLUMN public.products.b2c_moq IS 'Retail (B2C) minimum order quantity';

-- ────────────────────────────────────────────────────────────────────────────
-- 2. Wholesale price levels
-- ────────────────────────────────────────────────────────────────────────────
-- products.b2b_price is the wholesale price from products.moq upwards. Each row
-- here is a further level: "from min_quantity units, the unit price is ...".
-- The level reached applies to the WHOLE quantity ordered. Any number of levels.

CREATE TABLE IF NOT EXISTS public.product_price_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  min_quantity integer NOT NULL CHECK (min_quantity >= 1),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, min_quantity)
);

CREATE INDEX IF NOT EXISTS idx_product_price_tiers_product
  ON public.product_price_tiers (product_id, min_quantity);

ALTER TABLE public.product_price_tiers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view price tiers" ON public.product_price_tiers;
CREATE POLICY "Anyone can view price tiers"
  ON public.product_price_tiers FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Suppliers manage own price tiers" ON public.product_price_tiers;
CREATE POLICY "Suppliers manage own price tiers"
  ON public.product_price_tiers FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.products p
      JOIN public.suppliers s ON s.id = p.supplier_id
      WHERE p.id = product_price_tiers.product_id
        AND s.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.products p
      JOIN public.suppliers s ON s.id = p.supplier_id
      WHERE p.id = product_price_tiers.product_id
        AND s.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins manage all price tiers" ON public.product_price_tiers;
CREATE POLICY "Admins manage all price tiers"
  ON public.product_price_tiers FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

GRANT SELECT ON public.product_price_tiers TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_price_tiers TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. Exchange rates on the server
-- ────────────────────────────────────────────────────────────────────────────
-- Until now the rate used to charge a card lived only in the app. Seeded with
-- the same figures the apps carry; an admin can edit them here.

CREATE TABLE IF NOT EXISTS public.currency_rates (
  code text PRIMARY KEY,
  rate_per_usd numeric(18,6) NOT NULL CHECK (rate_per_usd > 0),
  decimals smallint NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 3),
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.currency_rates (code, rate_per_usd, decimals) VALUES
  ('USD', 1, 2), ('EUR', 0.92, 2), ('GBP', 0.79, 2), ('AED', 3.67, 2), ('SAR', 3.75, 2),
  ('KWD', 0.31, 3), ('OMR', 0.38, 3), ('QAR', 3.64, 2), ('BHD', 0.38, 3), ('PKR', 278.5, 0),
  ('INR', 83.5, 2), ('NPR', 133.4, 0), ('BDT', 117.0, 2), ('CAD', 1.36, 2), ('AUD', 1.52, 2),
  ('JPY', 155.0, 0), ('CNY', 7.25, 2), ('CHF', 0.9, 2), ('TRY', 34.0, 2), ('SGD', 1.35, 2),
  ('MYR', 4.7, 2), ('NZD', 1.64, 2), ('SEK', 10.6, 2), ('NOK', 10.8, 2), ('DKK', 6.85, 2),
  ('PLN', 3.98, 2), ('ZAR', 18.2, 2), ('BRL', 5.4, 2), ('MXN', 18.1, 2), ('HKD', 7.8, 2),
  ('KRW', 1380.0, 0), ('THB', 36.5, 2), ('PHP', 58.5, 2), ('IDR', 16200.0, 0), ('VND', 25400.0, 0)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.currency_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view currency rates" ON public.currency_rates;
CREATE POLICY "Anyone can view currency rates"
  ON public.currency_rates FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins manage currency rates" ON public.currency_rates;
CREATE POLICY "Admins manage currency rates"
  ON public.currency_rates FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

GRANT SELECT ON public.currency_rates TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.currency_rates TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 4. Price and minimum for one product at one quantity
-- ────────────────────────────────────────────────────────────────────────────
-- The single source of truth for "what does this cost and how many must be
-- bought". Product page, cart, checkout and the order itself all go through it.
--
-- p_is_business: the buyer has a business (B2B) account. Wholesale prices are
-- for business accounts only — change that rule here and nowhere else.
--
-- On a product sold both ways a business buyer gets the wholesale price once
-- the quantity reaches the wholesale minimum; below it they buy at retail like
-- anyone else, so the two options work independently on the same listing.

CREATE OR REPLACE FUNCTION public.product_purchase_terms(
  p_product_id uuid,
  p_quantity integer,
  p_is_business boolean
)
RETURNS TABLE (
  purchasable boolean,
  reason text,
  is_wholesale boolean,
  unit_price numeric,
  min_quantity integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p public.products%ROWTYPE;
  v_qty integer := GREATEST(COALESCE(p_quantity, 1), 1);
  v_wholesale_ok boolean;
  v_retail_ok boolean;
  v_tier_price numeric;
BEGIN
  SELECT * INTO v_p FROM public.products WHERE id = p_product_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'This product is no longer available'::text, false, NULL::numeric, 1;
    RETURN;
  END IF;

  v_wholesale_ok := v_p.selling_mode IN ('wholesale', 'both')
    AND v_p.b2b_price IS NOT NULL
    AND COALESCE(p_is_business, false);
  v_retail_ok := v_p.selling_mode IN ('retail', 'both') AND v_p.b2c_price IS NOT NULL;

  IF v_wholesale_ok AND (v_qty >= v_p.moq OR NOT v_retail_ok) THEN
    SELECT t.unit_price INTO v_tier_price
    FROM public.product_price_tiers t
    WHERE t.product_id = v_p.id AND t.min_quantity <= v_qty
    ORDER BY t.min_quantity DESC
    LIMIT 1;

    RETURN QUERY SELECT true, NULL::text, true, COALESCE(v_tier_price, v_p.b2b_price), v_p.moq;
  ELSIF v_retail_ok THEN
    RETURN QUERY SELECT true, NULL::text, false, v_p.b2c_price, v_p.b2c_moq;
  ELSE
    RETURN QUERY SELECT
      false,
      'This product is sold wholesale only and needs a business account'::text,
      true,
      NULL::numeric,
      v_p.moq;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.product_purchase_terms(uuid, integer, boolean) TO anon, authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 5. Checkout sessions
-- ────────────────────────────────────────────────────────────────────────────
-- A checkout session is the server's own priced copy of the cart, taken at the
-- moment the buyer presses "Place order". It holds the stock for a short time
-- while the card is charged. The card is charged the session's total — never a
-- figure sent by the browser — and the order is created from this copy once
-- the payment is confirmed. `orders` therefore still only ever holds PAID
-- orders, so dashboards, reports and notifications are unaffected.

CREATE TABLE IF NOT EXISTS public.checkout_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- open | completed | expired | cancelled | failed | refunded
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'completed', 'expired', 'cancelled', 'failed', 'refunded')),
  stock_reserved boolean NOT NULL DEFAULT false,
  order_number text NOT NULL UNIQUE,
  currency text NOT NULL,
  subtotal numeric(12,2) NOT NULL,
  shipping_fee numeric(12,2) NOT NULL DEFAULT 0,
  vat_amount numeric(12,2) NOT NULL DEFAULT 0,
  platform_commission numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL,
  shipping_country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  shipping_address jsonb NOT NULL,
  supplier_shipping_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  payment_intent_id text,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_checkout_sessions_user ON public.checkout_sessions (user_id, status);
CREATE INDEX IF NOT EXISTS idx_checkout_sessions_open_expiry
  ON public.checkout_sessions (expires_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_checkout_sessions_payment_intent
  ON public.checkout_sessions (payment_intent_id);

CREATE TABLE IF NOT EXISTS public.checkout_session_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.checkout_sessions(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  product_sku text,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12,2) NOT NULL,
  subtotal numeric(12,2) NOT NULL,
  supplier_amount numeric(12,2) NOT NULL,
  platform_commission numeric(12,2) NOT NULL,
  is_wholesale boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_checkout_session_items_session
  ON public.checkout_session_items (session_id);

ALTER TABLE public.checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkout_session_items ENABLE ROW LEVEL SECURITY;

-- Read-only for the buyer. Every write goes through the functions below.
DROP POLICY IF EXISTS "Users view own checkout sessions" ON public.checkout_sessions;
CREATE POLICY "Users view own checkout sessions"
  ON public.checkout_sessions FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Users view own checkout session items" ON public.checkout_session_items;
CREATE POLICY "Users view own checkout session items"
  ON public.checkout_session_items FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.checkout_sessions s
      WHERE s.id = checkout_session_items.session_id
        AND (s.user_id = auth.uid() OR public.is_admin())
    )
  );

REVOKE ALL ON public.checkout_sessions FROM anon, authenticated;
REVOKE ALL ON public.checkout_session_items FROM anon, authenticated;
GRANT SELECT ON public.checkout_sessions TO authenticated;
GRANT SELECT ON public.checkout_session_items TO authenticated;

-- Whether a line was bought at retail or wholesale, kept on the order itself.
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS is_wholesale boolean;

-- ────────────────────────────────────────────────────────────────────────────
-- 6a. Price the caller's cart (internal)
-- ────────────────────────────────────────────────────────────────────────────
-- Returns { ok, errors[], lines[], suppliers[], totals... }. Never trusts a
-- price, a minimum or a stock figure from the client: only the cart's product
-- ids and quantities are read, everything else comes from the tables.
--
-- p_variants: [{ product_id, color, size, quantity }] — the colour / size the
-- buyer picked. They only label the order lines; a line is split per variant
-- when the quantities add up to the cart quantity for that product.

CREATE OR REPLACE FUNCTION public.checkout_compute(
  p_user_id uuid,
  p_country_id uuid,
  p_currency text,
  p_variants jsonb,
  p_lock boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_currency text := upper(COALESCE(NULLIF(btrim(p_currency), ''), 'USD'));
  v_rate numeric;
  v_dp integer;
  v_src_rate numeric;
  v_factor numeric;
  v_is_business boolean;
  v_country public.countries%ROWTYPE;
  v_has_country boolean := false;
  v_default_retail numeric := 11;
  v_default_b2b numeric := 6;
  v_variants jsonb := CASE WHEN jsonb_typeof(p_variants) = 'array' THEN p_variants ELSE '[]'::jsonb END;
  v_errors jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_suppliers jsonb := '[]'::jsonb;
  v_breakdown jsonb := '{}'::jsonb;
  v_pieces jsonb;
  v_picked jsonb;
  v_piece jsonb;
  v_terms record;
  v_unit numeric;
  v_line_subtotal numeric;
  v_commission_pct numeric;
  v_commission numeric;
  v_piece_qty integer;
  v_subtotal numeric := 0;
  v_shipping numeric := 0;
  v_vat numeric := 0;
  v_platform_commission numeric := 0;
  v_fee numeric;
  v_charge numeric;
  v_days integer;
  v_cart_count integer := 0;
  r record;
  grp record;
BEGIN
  SELECT rate_per_usd, LEAST(decimals, 2) INTO v_rate, v_dp
  FROM public.currency_rates
  WHERE code = v_currency AND is_active;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array(jsonb_build_object(
        'code', 'UNSUPPORTED_CURRENCY',
        'message', 'Payments in ' || v_currency || ' are not supported'
      ))
    );
  END IF;

  SELECT (role = 'b2b') INTO v_is_business FROM public.profiles WHERE id = p_user_id;
  v_is_business := COALESCE(v_is_business, false);

  IF p_country_id IS NOT NULL THEN
    SELECT * INTO v_country FROM public.countries WHERE id = p_country_id AND is_active IS NOT FALSE;
    IF FOUND THEN
      v_has_country := true;
    ELSE
      v_errors := v_errors || jsonb_build_object(
        'code', 'INVALID_COUNTRY',
        'message', 'We do not deliver to the selected country'
      );
    END IF;
  END IF;

  SELECT COALESCE(retail_commission_rate, 11), COALESCE(b2b_commission_rate, 6)
  INTO v_default_retail, v_default_b2b
  FROM public.payment_settings
  WHERE id = 1;
  v_default_retail := COALESCE(v_default_retail, 11);
  v_default_b2b := COALESCE(v_default_b2b, 6);

  -- Hold the product rows so two buyers cannot both take the last units.
  -- Always in id order, so two checkouts can never deadlock each other.
  IF p_lock THEN
    PERFORM 1
    FROM public.products p
    WHERE p.id IN (SELECT product_id FROM public.cart_items WHERE user_id = p_user_id)
    ORDER BY p.id
    FOR UPDATE;
  END IF;

  FOR r IN
    SELECT
      p.id AS product_id, p.name, p.sku, p.supplier_id, p.stock_quantity, p.is_active,
      upper(COALESCE(NULLIF(btrim(p.currency), ''), 'USD')) AS currency,
      COALESCE(p.shipping_cost, 0) AS shipping_cost,
      p.specifications,
      c.quantity,
      s.business_name,
      COALESCE(s.custom_commission_enabled, false) AS custom_commission,
      s.commission_rate, s.b2b_commission_rate
    FROM (
      SELECT product_id, sum(quantity)::integer AS quantity
      FROM public.cart_items
      WHERE user_id = p_user_id AND product_id IS NOT NULL
      GROUP BY product_id
    ) c
    JOIN public.products p ON p.id = c.product_id
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    ORDER BY p.id
  LOOP
    v_cart_count := v_cart_count + 1;

    IF r.is_active IS FALSE THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'UNAVAILABLE', 'product_id', r.product_id,
        'message', r.name || ' is no longer available'
      );
      CONTINUE;
    END IF;

    IF r.quantity < 1 THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'INVALID_QUANTITY', 'product_id', r.product_id,
        'message', 'Invalid quantity for ' || r.name
      );
      CONTINUE;
    END IF;

    SELECT * INTO v_terms
    FROM public.product_purchase_terms(r.product_id, r.quantity, v_is_business);

    IF NOT v_terms.purchasable THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'NOT_ELIGIBLE', 'product_id', r.product_id,
        'message', r.name || ': ' || v_terms.reason
      );
      CONTINUE;
    END IF;

    IF r.quantity < v_terms.min_quantity THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'BELOW_MINIMUM', 'product_id', r.product_id,
        'min_quantity', v_terms.min_quantity,
        'message', 'The minimum order for ' || r.name || ' is ' || v_terms.min_quantity || ' units'
      );
      CONTINUE;
    END IF;

    IF r.quantity > COALESCE(r.stock_quantity, 0) THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'INSUFFICIENT_STOCK', 'product_id', r.product_id,
        'available', GREATEST(COALESCE(r.stock_quantity, 0), 0),
        'message', 'Only ' || GREATEST(COALESCE(r.stock_quantity, 0), 0) || ' of ' || r.name || ' available'
      );
      CONTINUE;
    END IF;

    SELECT rate_per_usd INTO v_src_rate FROM public.currency_rates WHERE code = r.currency;
    IF NOT FOUND THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'UNSUPPORTED_CURRENCY', 'product_id', r.product_id,
        'message', r.name || ' is priced in an unsupported currency'
      );
      CONTINUE;
    END IF;

    -- Product currency -> order currency.
    v_factor := v_rate / v_src_rate;
    v_unit := round(v_terms.unit_price * v_factor, v_dp);

    v_commission_pct := CASE
      WHEN r.custom_commission AND v_terms.is_wholesale
        AND COALESCE(r.b2b_commission_rate, r.commission_rate) IS NOT NULL
        THEN COALESCE(r.b2b_commission_rate, r.commission_rate)
      WHEN r.custom_commission AND NOT v_terms.is_wholesale AND r.commission_rate IS NOT NULL
        THEN r.commission_rate
      WHEN v_terms.is_wholesale THEN v_default_b2b
      ELSE v_default_retail
    END;

    -- One order line per product, or one per colour / size picked.
    v_pieces := jsonb_build_array(jsonb_build_object('quantity', r.quantity, 'name', r.name));

    SELECT jsonb_agg(e) INTO v_picked
    FROM jsonb_array_elements(v_variants) e
    WHERE e->>'product_id' = r.product_id::text
      AND (e->>'quantity') ~ '^[0-9]{1,9}$'
      AND (e->>'quantity')::integer > 0;

    IF v_picked IS NOT NULL
      AND (SELECT sum((e->>'quantity')::integer) FROM jsonb_array_elements(v_picked) e) = r.quantity
      -- Only options the supplier actually listed on the product.
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_picked) e
        WHERE (COALESCE(e->>'color', '') <> ''
                AND NOT COALESCE(r.specifications->'colors' ? (e->>'color'), false))
           OR (COALESCE(e->>'size', '') <> ''
                AND NOT COALESCE(r.specifications->'sizes' ? (e->>'size'), false))
      )
    THEN
      SELECT jsonb_agg(jsonb_build_object(
        'quantity', (e->>'quantity')::integer,
        'name', r.name || CASE
          WHEN concat_ws(', ',
                 CASE WHEN COALESCE(e->>'color', '') <> '' THEN 'Colour: ' || (e->>'color') END,
                 CASE WHEN COALESCE(e->>'size', '') <> '' THEN 'Size: ' || (e->>'size') END
               ) <> ''
          THEN ' (' || concat_ws(', ',
                 CASE WHEN COALESCE(e->>'color', '') <> '' THEN 'Colour: ' || (e->>'color') END,
                 CASE WHEN COALESCE(e->>'size', '') <> '' THEN 'Size: ' || (e->>'size') END
               ) || ')'
          ELSE ''
        END
      ))
      INTO v_pieces
      FROM jsonb_array_elements(v_picked) e;
    END IF;

    FOR v_piece IN SELECT * FROM jsonb_array_elements(v_pieces)
    LOOP
      v_piece_qty := (v_piece->>'quantity')::integer;
      v_line_subtotal := round(v_unit * v_piece_qty, v_dp);
      v_commission := round(v_line_subtotal * v_commission_pct / 100, v_dp);

      v_lines := v_lines || jsonb_build_object(
        'product_id', r.product_id,
        'supplier_id', r.supplier_id,
        'supplier_name', COALESCE(r.business_name, 'Marketplace supplier'),
        'product_name', v_piece->>'name',
        'product_sku', r.sku,
        'quantity', v_piece_qty,
        'unit_price', v_unit,
        'subtotal', v_line_subtotal,
        'platform_commission', v_commission,
        'supplier_amount', v_line_subtotal - v_commission,
        'is_wholesale', v_terms.is_wholesale,
        'min_quantity', v_terms.min_quantity,
        -- Used only when the supplier has no rate for the destination.
        'shipping_fallback', round(r.shipping_cost * v_factor * v_piece_qty, v_dp)
      );

      v_subtotal := v_subtotal + v_line_subtotal;
      v_platform_commission := v_platform_commission + v_commission;
    END LOOP;
  END LOOP;

  IF v_cart_count = 0 THEN
    v_errors := v_errors || jsonb_build_object('code', 'EMPTY_CART', 'message', 'Your cart is empty');
  END IF;

  -- One delivery per supplier.
  FOR grp IN
    SELECT l.supplier_id, max(l.supplier_name) AS supplier_name, sum(l.shipping_fallback) AS fallback
    FROM jsonb_to_recordset(v_lines)
      AS l(supplier_id uuid, supplier_name text, shipping_fallback numeric)
    GROUP BY l.supplier_id
  LOOP
    v_fee := COALESCE(grp.fallback, 0);
    v_charge := NULL;
    v_days := NULL;

    IF v_has_country AND grp.supplier_id IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.suppliers sup
        WHERE sup.id = grp.supplier_id
          AND sup.ships_worldwide IS FALSE
          AND NOT (v_country.id = ANY (COALESCE(sup.ship_to_country_ids, '{}'::uuid[])))
      ) THEN
        v_errors := v_errors || jsonb_build_object(
          'code', 'NO_DELIVERY', 'supplier_id', grp.supplier_id,
          'message', grp.supplier_name || ' does not ship to ' || v_country.name
        );
      END IF;

      SELECT ssr.shipping_charge, ssr.delivery_time_days INTO v_charge, v_days
      FROM public.supplier_shipping_rates ssr
      WHERE ssr.supplier_id = grp.supplier_id
        AND ssr.country_id = v_country.id
        AND ssr.is_active IS NOT FALSE;

      IF FOUND THEN
        -- Shipping rates are entered in USD, like product prices by default.
        v_fee := round(COALESCE(v_charge, 0) * v_rate, v_dp);
      ELSE
        v_days := NULL;
      END IF;
    END IF;

    v_shipping := v_shipping + v_fee;
    v_suppliers := v_suppliers || jsonb_build_object(
      'supplier_id', grp.supplier_id,
      'supplier_name', grp.supplier_name,
      'shipping_fee', v_fee,
      'delivery_days', v_days
    );

    IF grp.supplier_id IS NOT NULL THEN
      v_breakdown := v_breakdown || jsonb_build_object(grp.supplier_id::text, v_fee);
    END IF;
  END LOOP;

  IF v_has_country AND COALESCE(v_country.vat_type, 'excluded') <> 'included' THEN
    v_vat := round(v_subtotal * COALESCE(v_country.vat_percentage, 0) / 100, v_dp);
  END IF;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_errors) = 0,
    'errors', v_errors,
    'is_business', v_is_business,
    'currency', v_currency,
    'lines', v_lines,
    'suppliers', v_suppliers,
    'supplier_shipping_breakdown', v_breakdown,
    'subtotal', v_subtotal,
    'shipping_fee', v_shipping,
    'vat_amount', v_vat,
    'vat_included', v_has_country AND COALESCE(v_country.vat_type, 'excluded') = 'included',
    'platform_commission', v_platform_commission,
    'total', v_subtotal + v_shipping + v_vat
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_compute(uuid, uuid, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 6b. Release held stock
-- ────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.checkout_release_session(p_session_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.checkout_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.checkout_sessions WHERE id = p_session_id FOR UPDATE;

  IF NOT FOUND OR v_session.status <> 'open' THEN
    RETURN;
  END IF;

  IF v_session.stock_reserved THEN
    UPDATE public.products p
    SET stock_quantity = COALESCE(p.stock_quantity, 0) + x.quantity
    FROM (
      SELECT product_id, sum(quantity)::integer AS quantity
      FROM public.checkout_session_items
      WHERE session_id = p_session_id AND product_id IS NOT NULL
      GROUP BY product_id
    ) x
    WHERE p.id = x.product_id;
  END IF;

  UPDATE public.checkout_sessions
  SET status = p_status, stock_reserved = false
  WHERE id = p_session_id;
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_release_session(uuid, text) FROM PUBLIC, anon, authenticated;

-- Puts back the stock of every checkout that was started but never paid.
CREATE OR REPLACE FUNCTION public.checkout_release_expired()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_count integer := 0;
BEGIN
  FOR v_id IN
    SELECT id FROM public.checkout_sessions
    WHERE status = 'open' AND expires_at < now()
    ORDER BY id
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.checkout_release_session(v_id, 'expired');
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_release_expired() FROM PUBLIC, anon, authenticated;

-- Every new checkout clears expired ones first, so this schedule is only a
-- tidy-up for quiet periods. Skipped silently where pg_cron is not enabled.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'release-expired-checkouts',
      '*/5 * * * *',
      'SELECT public.checkout_release_expired()'
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron schedule skipped: %', SQLERRM;
END $$;

-- ────────────────────────────────────────────────────────────────────────────
-- 6c. Functions the apps call
-- ────────────────────────────────────────────────────────────────────────────

-- Live prices for the cart and checkout screens. Reserves nothing.
CREATE OR REPLACE FUNCTION public.checkout_quote(
  p_country_id uuid DEFAULT NULL,
  p_currency text DEFAULT 'USD',
  p_variants jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  RETURN public.checkout_compute(auth.uid(), p_country_id, p_currency, p_variants, false);
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_quote(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_quote(uuid, text, jsonb) TO authenticated;

-- "Place order": validates the cart, fixes the prices and holds the stock for
-- 30 minutes. Returns the same shape as checkout_quote plus session_id; when
-- ok is false nothing was reserved and `errors` says why.
CREATE OR REPLACE FUNCTION public.checkout_begin(
  p_country_id uuid,
  p_address jsonb,
  p_currency text DEFAULT 'USD',
  p_variants jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_quote jsonb;
  v_session_id uuid;
  v_order_number text;
  v_country_name text;
  v_address jsonb;
  v_old uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not signed in';
  END IF;

  PERFORM public.checkout_release_expired();

  -- A buyer has one checkout at a time: starting again (for example after a
  -- declined card) gives back what the previous attempt was holding.
  FOR v_old IN
    SELECT id FROM public.checkout_sessions
    WHERE user_id = v_user AND status = 'open'
    ORDER BY id
  LOOP
    PERFORM public.checkout_release_session(v_old, 'cancelled');
  END LOOP;

  IF p_country_id IS NULL
    OR jsonb_typeof(p_address) IS DISTINCT FROM 'object'
    OR COALESCE(btrim(p_address->>'street'), '') = ''
    OR COALESCE(btrim(p_address->>'city'), '') = ''
    OR COALESCE(btrim(p_address->>'state'), '') = ''
    OR COALESCE(btrim(p_address->>'zipCode'), '') = ''
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array(jsonb_build_object(
        'code', 'ADDRESS_REQUIRED',
        'message', 'Please complete the shipping address and select a destination country'
      ))
    );
  END IF;

  v_quote := public.checkout_compute(v_user, p_country_id, p_currency, p_variants, true);

  IF NOT (v_quote->>'ok')::boolean THEN
    RETURN v_quote;
  END IF;

  SELECT name INTO v_country_name FROM public.countries WHERE id = p_country_id;

  v_address := jsonb_build_object(
    'street', btrim(p_address->>'street'),
    'city', btrim(p_address->>'city'),
    'state', btrim(p_address->>'state'),
    'zipCode', btrim(p_address->>'zipCode'),
    'country', v_country_name
  );

  v_order_number := 'ORD-' || (extract(epoch FROM clock_timestamp()) * 1000)::bigint
    || lpad((floor(random() * 1000))::integer::text, 3, '0');

  INSERT INTO public.checkout_sessions (
    user_id, status, stock_reserved, order_number, currency,
    subtotal, shipping_fee, vat_amount, platform_commission, total,
    shipping_country_id, shipping_address, supplier_shipping_breakdown, notes, expires_at
  )
  VALUES (
    v_user, 'open', true, v_order_number, v_quote->>'currency',
    (v_quote->>'subtotal')::numeric, (v_quote->>'shipping_fee')::numeric,
    (v_quote->>'vat_amount')::numeric, (v_quote->>'platform_commission')::numeric,
    (v_quote->>'total')::numeric,
    p_country_id, v_address, v_quote->'supplier_shipping_breakdown',
    (
      SELECT string_agg(l.product_name || ' x' || l.quantity, ' | ')
      FROM jsonb_to_recordset(v_quote->'lines') AS l(product_name text, quantity integer)
    ),
    now() + interval '30 minutes'
  )
  RETURNING id INTO v_session_id;

  INSERT INTO public.checkout_session_items (
    session_id, product_id, supplier_id, product_name, product_sku, quantity,
    unit_price, subtotal, supplier_amount, platform_commission, is_wholesale
  )
  SELECT
    v_session_id, l.product_id, l.supplier_id, l.product_name, l.product_sku, l.quantity,
    l.unit_price, l.subtotal, l.supplier_amount, l.platform_commission, l.is_wholesale
  FROM jsonb_to_recordset(v_quote->'lines') AS l(
    product_id uuid, supplier_id uuid, product_name text, product_sku text, quantity integer,
    unit_price numeric, subtotal numeric, supplier_amount numeric, platform_commission numeric,
    is_wholesale boolean
  );

  -- Hold the stock. The product rows are still locked from checkout_compute.
  UPDATE public.products p
  SET stock_quantity = p.stock_quantity - x.quantity
  FROM (
    SELECT product_id, sum(quantity)::integer AS quantity
    FROM public.checkout_session_items
    WHERE session_id = v_session_id
    GROUP BY product_id
  ) x
  WHERE p.id = x.product_id;

  RETURN v_quote || jsonb_build_object(
    'session_id', v_session_id,
    'order_number', v_order_number,
    'expires_at', now() + interval '30 minutes'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_begin(uuid, jsonb, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_begin(uuid, jsonb, text, jsonb) TO authenticated;

-- The buyer backed out, or the card was declined: give the stock back now
-- instead of waiting for the session to expire.
CREATE OR REPLACE FUNCTION public.checkout_cancel(p_session_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.checkout_sessions
    WHERE id = p_session_id AND user_id = auth.uid()
  ) THEN
    RETURN;
  END IF;

  PERFORM public.checkout_release_session(p_session_id, 'cancelled');
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_cancel(uuid) TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 6d. Turn a paid checkout into an order (server only)
-- ────────────────────────────────────────────────────────────────────────────
-- Called by the `complete-checkout` function and the Stripe webhook AFTER they
-- have confirmed with Stripe that the payment succeeded for the exact amount.
-- Safe to call twice: the second call returns the order already created.
--
-- Returns { ok: true, order_id, order_number } or
--         { ok: false, code: 'OUT_OF_STOCK' | 'NOT_FOUND' | ... } — on
-- OUT_OF_STOCK the caller refunds the payment.

CREATE OR REPLACE FUNCTION public.checkout_finalize(p_session_id uuid, p_payment_intent_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.checkout_sessions%ROWTYPE;
  v_order_id uuid;
  v_short record;
BEGIN
  SELECT * INTO v_session FROM public.checkout_sessions WHERE id = p_session_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  IF v_session.status = 'completed' THEN
    RETURN jsonb_build_object(
      'ok', true, 'order_id', v_session.order_id,
      'order_number', v_session.order_number, 'already_completed', true
    );
  END IF;

  IF v_session.status IN ('failed', 'refunded') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OUT_OF_STOCK');
  END IF;

  -- The hold ran out (or was cancelled) before the payment landed: take the
  -- stock again if it is still there, otherwise the payment must be refunded.
  IF NOT v_session.stock_reserved THEN
    PERFORM 1
    FROM public.products p
    WHERE p.id IN (
      SELECT product_id FROM public.checkout_session_items WHERE session_id = p_session_id
    )
    ORDER BY p.id
    FOR UPDATE;

    SELECT x.product_id INTO v_short
    FROM (
      SELECT product_id, sum(quantity)::integer AS quantity
      FROM public.checkout_session_items
      WHERE session_id = p_session_id AND product_id IS NOT NULL
      GROUP BY product_id
    ) x
    LEFT JOIN public.products p ON p.id = x.product_id
    WHERE p.id IS NULL OR COALESCE(p.stock_quantity, 0) < x.quantity
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.checkout_sessions
      SET status = 'failed', payment_intent_id = COALESCE(p_payment_intent_id, payment_intent_id)
      WHERE id = p_session_id;
      RETURN jsonb_build_object('ok', false, 'code', 'OUT_OF_STOCK');
    END IF;

    UPDATE public.products p
    SET stock_quantity = p.stock_quantity - x.quantity
    FROM (
      SELECT product_id, sum(quantity)::integer AS quantity
      FROM public.checkout_session_items
      WHERE session_id = p_session_id AND product_id IS NOT NULL
      GROUP BY product_id
    ) x
    WHERE p.id = x.product_id;
  END IF;

  INSERT INTO public.orders (
    order_number, user_id, status, subtotal, tax, shipping_fee, vat_amount,
    shipping_country_id, platform_commission, total, currency,
    shipping_address, billing_address, notes, supplier_shipping_breakdown
  )
  VALUES (
    v_session.order_number, v_session.user_id, 'pending', v_session.subtotal, 0,
    v_session.shipping_fee, v_session.vat_amount, v_session.shipping_country_id,
    v_session.platform_commission, v_session.total, v_session.currency,
    v_session.shipping_address, v_session.shipping_address, v_session.notes,
    v_session.supplier_shipping_breakdown
  )
  RETURNING id INTO v_order_id;

  -- One statement, so each supplier gets a single "new order" notification.
  INSERT INTO public.order_items (
    order_id, product_id, supplier_id, product_name, product_sku, quantity,
    unit_price, subtotal, supplier_amount, platform_commission, is_wholesale
  )
  SELECT
    v_order_id, i.product_id, i.supplier_id, i.product_name, i.product_sku, i.quantity,
    i.unit_price, i.subtotal, i.supplier_amount, i.platform_commission, i.is_wholesale
  FROM public.checkout_session_items i
  WHERE i.session_id = p_session_id;

  INSERT INTO public.payments (
    order_id, payment_gateway, payment_method, transaction_id,
    amount, currency, status, completed_at
  )
  VALUES (
    v_order_id, 'stripe', 'card', COALESCE(p_payment_intent_id, v_session.payment_intent_id),
    v_session.total, v_session.currency, 'completed', now()
  );

  -- Only what was just bought leaves the cart.
  DELETE FROM public.cart_items c
  WHERE c.user_id = v_session.user_id
    AND c.product_id IN (
      SELECT product_id FROM public.checkout_session_items WHERE session_id = p_session_id
    );

  UPDATE public.checkout_sessions
  SET status = 'completed',
      stock_reserved = false, -- the stock now belongs to the order
      order_id = v_order_id,
      payment_intent_id = COALESCE(p_payment_intent_id, payment_intent_id),
      completed_at = now()
  WHERE id = p_session_id;

  RETURN jsonb_build_object(
    'ok', true, 'order_id', v_order_id, 'order_number', v_session.order_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_finalize(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_finalize(uuid, text) TO service_role;

-- ────────────────────────────────────────────────────────────────────────────
-- 7. Cancelled orders give their stock back
-- ────────────────────────────────────────────────────────────────────────────
-- Only when the order is cancelled before it was shipped: once goods have left
-- the supplier, a cancellation or refund does not put them back on the shelf —
-- the supplier adjusts stock when the goods are actually returned.

CREATE OR REPLACE FUNCTION public.restore_stock_on_order_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status IN ('pending', 'processing', 'confirmed') THEN
    UPDATE public.products p
    SET stock_quantity = COALESCE(p.stock_quantity, 0) + x.quantity
    FROM (
      SELECT product_id, sum(quantity)::integer AS quantity
      FROM public.order_items
      WHERE order_id = NEW.id AND product_id IS NOT NULL
      GROUP BY product_id
    ) x
    WHERE p.id = x.product_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS restore_stock_on_order_cancel ON public.orders;
CREATE TRIGGER restore_stock_on_order_cancel
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.restore_stock_on_order_cancel();
