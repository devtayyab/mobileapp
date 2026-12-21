-- ============================================================================
-- Product variations with their own SKU / stock / prices, and a guard on roles
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
-- Run AFTER 20261221000000_selling_modes_price_tiers_server_checkout.sql.
--
--   1. profiles.role can no longer be changed by the account holder
--   2. product_variants: a colour / size / model with its own SKU and stock,
--      and optionally its own retail price, wholesale price, wholesale minimum
--      and wholesale price levels
--   3. the cart, the checkout and orders carry the chosen variation
--   4. pricing and stock functions from the previous migration, variation-aware

-- ────────────────────────────────────────────────────────────────────────────
-- 1. Nobody promotes themselves
-- ────────────────────────────────────────────────────────────────────────────
-- The "update own profile" policy has no column restriction, so any signed-in
-- user could set their own role — including to admin — with one API call.
--
-- A role now only changes through: an admin, the server (sign-up trigger,
-- upgrade_to_business_account), or — for app versions that still write the
-- role right after sign-up — the account's first 15 minutes, and then only
-- from customer to business or supplier. Anything else is quietly ignored so
-- the rest of a profile save (name, phone, address) still goes through.

CREATE OR REPLACE FUNCTION public.profiles_guard_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
    -- Direct API calls run as these roles; server functions and the service
    -- key do not, and are trusted.
    AND current_user IN ('authenticated', 'anon')
    AND NOT public.is_admin()
  THEN
    IF NOT (
      OLD.role = 'customer'
      AND NEW.role IN ('b2b', 'supplier')
      AND OLD.created_at > now() - interval '15 minutes'
    ) THEN
      NEW.role := OLD.role;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_guard_role ON public.profiles;
CREATE TRIGGER profiles_guard_role
  BEFORE UPDATE OF role ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.profiles_guard_role();

-- ────────────────────────────────────────────────────────────────────────────
-- 2. Product variations
-- ────────────────────────────────────────────────────────────────────────────
-- A product with variations is bought per variation. Each has its own SKU and
-- stock. Price fields are optional: left empty, the variation uses the
-- product's price, minimum and price levels.
--
-- Wholesale quantities: ALL variations of a product are counted TOGETHER
-- (50 x M + 50 x L meets a minimum of 100 and reaches the 100-unit price).
-- The minimum is the product's. A variation may have its own wholesale price
-- and price levels; the level it reaches is still decided by the product total.

CREATE TABLE IF NOT EXISTS public.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  -- What the buyer sees, e.g. "Red / M".
  name text NOT NULL,
  -- The characteristics behind the name, e.g. {"Colour": "Red", "Size": "M"}.
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  sku text,
  stock_quantity integer NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  b2c_price numeric(10,2) CHECK (b2c_price IS NULL OR b2c_price > 0),
  b2b_price numeric(10,2) CHECK (b2b_price IS NULL OR b2b_price > 0),
  is_active boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, name)
);

-- An earlier draft gave each variation its own minimum; the minimum is the product's.
ALTER TABLE public.product_variants DROP COLUMN IF EXISTS moq;

CREATE INDEX IF NOT EXISTS idx_product_variants_product
  ON public.product_variants (product_id, display_order);

ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view product variants" ON public.product_variants;
CREATE POLICY "Anyone can view product variants"
  ON public.product_variants FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Suppliers manage own product variants" ON public.product_variants;
CREATE POLICY "Suppliers manage own product variants"
  ON public.product_variants FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.products p
      JOIN public.suppliers s ON s.id = p.supplier_id
      WHERE p.id = product_variants.product_id
        AND s.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.products p
      JOIN public.suppliers s ON s.id = p.supplier_id
      WHERE p.id = product_variants.product_id
        AND s.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins manage all product variants" ON public.product_variants;
CREATE POLICY "Admins manage all product variants"
  ON public.product_variants FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

GRANT SELECT ON public.product_variants TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_variants TO authenticated;

-- The product's own stock figure is the total across its variations, so every
-- screen that already reads products.stock_quantity keeps showing the truth.
CREATE OR REPLACE FUNCTION public.sync_product_stock_from_variants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product_id uuid := COALESCE(NEW.product_id, OLD.product_id);
BEGIN
  UPDATE public.products p
  SET stock_quantity = t.total
  FROM (
    SELECT COALESCE(sum(stock_quantity), 0)::integer AS total, count(*) AS n
    FROM public.product_variants
    WHERE product_id = v_product_id AND is_active
  ) t
  WHERE p.id = v_product_id AND t.n > 0;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS sync_product_stock_from_variants ON public.product_variants;
CREATE TRIGGER sync_product_stock_from_variants
  AFTER INSERT OR DELETE OR UPDATE OF stock_quantity, is_active, product_id
  ON public.product_variants
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_product_stock_from_variants();

-- Price levels can belong to one variation. NULL = the product's own levels.
ALTER TABLE public.product_price_tiers
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE CASCADE;

ALTER TABLE public.product_price_tiers
  DROP CONSTRAINT IF EXISTS product_price_tiers_product_id_min_quantity_key;

CREATE UNIQUE INDEX IF NOT EXISTS product_price_tiers_product_level
  ON public.product_price_tiers (product_id, min_quantity) WHERE variant_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS product_price_tiers_variant_level
  ON public.product_price_tiers (variant_id, min_quantity) WHERE variant_id IS NOT NULL;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. The chosen variation travels with the cart, the checkout and the order
-- ────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.cart_items
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL;
ALTER TABLE public.checkout_session_items
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL;
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL;

-- The cart used to allow one row per product; with variations it is one row
-- per product AND variation. (No-op where that constraint does not exist.)
ALTER TABLE public.cart_items DROP CONSTRAINT IF EXISTS cart_items_cart_id_product_id_key;

-- ────────────────────────────────────────────────────────────────────────────
-- 4a. Price and minimum, now per variation
-- ────────────────────────────────────────────────────────────────────────────
-- p_quantity is the quantity the price is based on: the combined quantity of
-- the product across all its variations in the order (see above).

DROP FUNCTION IF EXISTS public.product_purchase_terms(uuid, integer, boolean);

CREATE OR REPLACE FUNCTION public.product_purchase_terms(
  p_product_id uuid,
  p_quantity integer,
  p_is_business boolean,
  p_variant_id uuid DEFAULT NULL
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
  v_v public.product_variants%ROWTYPE;
  v_qty integer := GREATEST(COALESCE(p_quantity, 1), 1);
  v_retail_price numeric;
  v_wholesale_price numeric;
  v_moq integer;
  v_own_levels boolean := false;
  v_wholesale_ok boolean;
  v_retail_ok boolean;
  v_tier_price numeric;
BEGIN
  SELECT * INTO v_p FROM public.products WHERE id = p_product_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'This product is no longer available'::text, false, NULL::numeric, 1;
    RETURN;
  END IF;

  v_retail_price := v_p.b2c_price;
  v_wholesale_price := v_p.b2b_price;
  v_moq := v_p.moq;

  IF p_variant_id IS NOT NULL THEN
    SELECT * INTO v_v
    FROM public.product_variants
    WHERE id = p_variant_id AND product_id = p_product_id;

    IF NOT FOUND OR NOT v_v.is_active THEN
      RETURN QUERY SELECT false, 'This option is no longer available'::text, false, NULL::numeric, 1;
      RETURN;
    END IF;

    v_retail_price := COALESCE(v_v.b2c_price, v_p.b2c_price);
    v_wholesale_price := COALESCE(v_v.b2b_price, v_p.b2b_price);

    -- A variation with its own wholesale price or price levels does not
    -- inherit the product's price levels.
    v_own_levels := v_v.b2b_price IS NOT NULL OR EXISTS (
      SELECT 1 FROM public.product_price_tiers t WHERE t.variant_id = v_v.id
    );
  END IF;

  v_wholesale_ok := v_p.selling_mode IN ('wholesale', 'both')
    AND v_wholesale_price IS NOT NULL
    AND COALESCE(p_is_business, false);
  v_retail_ok := v_p.selling_mode IN ('retail', 'both') AND v_retail_price IS NOT NULL;

  IF v_wholesale_ok AND (v_qty >= v_moq OR NOT v_retail_ok) THEN
    SELECT t.unit_price INTO v_tier_price
    FROM public.product_price_tiers t
    WHERE t.product_id = v_p.id
      AND t.min_quantity <= v_qty
      AND CASE WHEN v_own_levels THEN t.variant_id = p_variant_id ELSE t.variant_id IS NULL END
    ORDER BY t.min_quantity DESC
    LIMIT 1;

    RETURN QUERY SELECT true, NULL::text, true, COALESCE(v_tier_price, v_wholesale_price), v_moq;
  ELSIF v_retail_ok THEN
    RETURN QUERY SELECT true, NULL::text, false, v_retail_price, v_p.b2c_moq;
  ELSE
    RETURN QUERY SELECT
      false,
      'This product is sold wholesale only and needs a business account'::text,
      true,
      NULL::numeric,
      v_moq;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.product_purchase_terms(uuid, integer, boolean, uuid) TO anon, authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 4b. Moving stock: per variation where there is one, else on the product
-- ────────────────────────────────────────────────────────────────────────────
-- p_source: 'session' (checkout_session_items) or 'order' (order_items).
-- p_sign:   -1 takes the quantities off the shelf, +1 puts them back.

CREATE OR REPLACE FUNCTION public.checkout_move_stock(p_source text, p_id uuid, p_sign integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _stock_move (
    product_id uuid, variant_id uuid, quantity integer
  ) ON COMMIT DROP;
  TRUNCATE _stock_move;

  IF p_source = 'session' THEN
    INSERT INTO _stock_move
    SELECT product_id, variant_id, sum(quantity)::integer
    FROM public.checkout_session_items
    WHERE session_id = p_id AND product_id IS NOT NULL
    GROUP BY product_id, variant_id;
  ELSE
    INSERT INTO _stock_move
    SELECT product_id, variant_id, sum(quantity)::integer
    FROM public.order_items
    WHERE order_id = p_id AND product_id IS NOT NULL
    GROUP BY product_id, variant_id;
  END IF;

  -- Variations first; their trigger then refreshes the product's total.
  UPDATE public.product_variants v
  SET stock_quantity = GREATEST(v.stock_quantity + p_sign * m.quantity, 0)
  FROM _stock_move m
  WHERE m.variant_id IS NOT NULL AND v.id = m.variant_id;

  UPDATE public.products p
  SET stock_quantity = GREATEST(COALESCE(p.stock_quantity, 0) + p_sign * m.quantity, 0)
  FROM (
    SELECT product_id, sum(quantity)::integer AS quantity
    FROM _stock_move
    WHERE variant_id IS NULL
    GROUP BY product_id
  ) m
  WHERE p.id = m.product_id;
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_move_stock(text, uuid, integer) FROM PUBLIC, anon, authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 4c. Price the caller's cart (replaces the previous version)
-- ────────────────────────────────────────────────────────────────────────────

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
  v_available integer;
  v_label text;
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
  -- Variation stock only ever changes under its product's lock.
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
      c.variant_id, c.quantity,
      v.id AS variant_row_id, v.product_id AS variant_product_id, v.name AS variant_name,
      v.sku AS variant_sku, v.stock_quantity AS variant_stock, v.is_active AS variant_active,
      EXISTS (
        SELECT 1 FROM public.product_variants pv WHERE pv.product_id = p.id AND pv.is_active
      ) AS product_has_variants,
      -- All variations of a product are counted together.
      (sum(c.quantity) OVER (PARTITION BY p.id))::integer AS pricing_quantity,
      s.business_name,
      COALESCE(s.custom_commission_enabled, false) AS custom_commission,
      s.commission_rate, s.b2b_commission_rate
    FROM (
      SELECT product_id, variant_id, sum(quantity)::integer AS quantity
      FROM public.cart_items
      WHERE user_id = p_user_id AND product_id IS NOT NULL
      GROUP BY product_id, variant_id
    ) c
    JOIN public.products p ON p.id = c.product_id
    LEFT JOIN public.product_variants v ON v.id = c.variant_id
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    ORDER BY p.id, c.variant_id
  LOOP
    v_cart_count := v_cart_count + 1;
    v_label := r.name || CASE WHEN r.variant_row_id IS NOT NULL THEN ' (' || r.variant_name || ')' ELSE '' END;

    IF r.is_active IS FALSE THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'UNAVAILABLE', 'product_id', r.product_id, 'variant_id', r.variant_id,
        'message', r.name || ' is no longer available'
      );
      CONTINUE;
    END IF;

    IF r.variant_id IS NOT NULL
      AND (r.variant_row_id IS NULL OR r.variant_product_id <> r.product_id OR NOT r.variant_active)
    THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'UNAVAILABLE', 'product_id', r.product_id, 'variant_id', r.variant_id,
        'message', 'The selected option of ' || r.name || ' is no longer available'
      );
      CONTINUE;
    END IF;

    IF r.variant_id IS NULL AND r.product_has_variants THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'CHOOSE_OPTION', 'product_id', r.product_id,
        'message', 'Please choose an option for ' || r.name
      );
      CONTINUE;
    END IF;

    IF r.quantity < 1 THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'INVALID_QUANTITY', 'product_id', r.product_id, 'variant_id', r.variant_id,
        'message', 'Invalid quantity for ' || v_label
      );
      CONTINUE;
    END IF;

    SELECT * INTO v_terms
    FROM public.product_purchase_terms(r.product_id, r.pricing_quantity, v_is_business, r.variant_id);

    IF NOT v_terms.purchasable THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'NOT_ELIGIBLE', 'product_id', r.product_id, 'variant_id', r.variant_id,
        'message', v_label || ': ' || v_terms.reason
      );
      CONTINUE;
    END IF;

    IF r.pricing_quantity < v_terms.min_quantity THEN
      -- Said once per product, not once per variation.
      IF NOT v_errors @> jsonb_build_array(
        jsonb_build_object('code', 'BELOW_MINIMUM', 'product_id', r.product_id)
      ) THEN
        v_errors := v_errors || jsonb_build_object(
          'code', 'BELOW_MINIMUM', 'product_id', r.product_id,
          'min_quantity', v_terms.min_quantity,
          'message', 'The minimum order for ' || r.name || ' is ' || v_terms.min_quantity
            || ' units' || CASE WHEN r.variant_id IS NOT NULL THEN ' in total' ELSE '' END
        );
      END IF;
      CONTINUE;
    END IF;

    v_available := GREATEST(
      COALESCE(CASE WHEN r.variant_id IS NOT NULL THEN r.variant_stock ELSE r.stock_quantity END, 0),
      0
    );

    IF r.quantity > v_available THEN
      v_errors := v_errors || jsonb_build_object(
        'code', 'INSUFFICIENT_STOCK', 'product_id', r.product_id, 'variant_id', r.variant_id,
        'available', v_available,
        'message', 'Only ' || v_available || ' of ' || v_label || ' available'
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

    v_pieces := jsonb_build_array(jsonb_build_object('quantity', r.quantity, 'name', v_label));

    -- Products WITHOUT real variations may still carry the colour / size the
    -- buyer typed-in from the product's option lists: those only label lines.
    IF r.variant_id IS NULL THEN
      SELECT jsonb_agg(e) INTO v_picked
      FROM jsonb_array_elements(v_variants) e
      WHERE e->>'product_id' = r.product_id::text
        AND (e->>'quantity') ~ '^[0-9]{1,9}$'
        AND (e->>'quantity')::integer > 0;

      IF v_picked IS NOT NULL
        AND (SELECT sum((e->>'quantity')::integer) FROM jsonb_array_elements(v_picked) e) = r.quantity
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
    END IF;

    FOR v_piece IN SELECT * FROM jsonb_array_elements(v_pieces)
    LOOP
      v_piece_qty := (v_piece->>'quantity')::integer;
      v_line_subtotal := round(v_unit * v_piece_qty, v_dp);
      v_commission := round(v_line_subtotal * v_commission_pct / 100, v_dp);

      v_lines := v_lines || jsonb_build_object(
        'product_id', r.product_id,
        'variant_id', r.variant_id,
        'supplier_id', r.supplier_id,
        'supplier_name', COALESCE(r.business_name, 'Marketplace supplier'),
        'product_name', v_piece->>'name',
        'product_sku', COALESCE(r.variant_sku, r.sku),
        'quantity', v_piece_qty,
        'unit_price', v_unit,
        'subtotal', v_line_subtotal,
        'platform_commission', v_commission,
        'supplier_amount', v_line_subtotal - v_commission,
        'is_wholesale', v_terms.is_wholesale,
        'min_quantity', v_terms.min_quantity,
        'pricing_quantity', r.pricing_quantity,
        'available', v_available,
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
-- 4d. Hold / release / finalize / cancel, moving variation stock too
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
    PERFORM public.checkout_move_stock('session', p_session_id, 1);
  END IF;

  UPDATE public.checkout_sessions
  SET status = p_status, stock_reserved = false
  WHERE id = p_session_id;
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_release_session(uuid, text) FROM PUBLIC, anon, authenticated;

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
    session_id, product_id, variant_id, supplier_id, product_name, product_sku, quantity,
    unit_price, subtotal, supplier_amount, platform_commission, is_wholesale
  )
  SELECT
    v_session_id, l.product_id, l.variant_id, l.supplier_id, l.product_name, l.product_sku,
    l.quantity, l.unit_price, l.subtotal, l.supplier_amount, l.platform_commission, l.is_wholesale
  FROM jsonb_to_recordset(v_quote->'lines') AS l(
    product_id uuid, variant_id uuid, supplier_id uuid, product_name text, product_sku text,
    quantity integer, unit_price numeric, subtotal numeric, supplier_amount numeric,
    platform_commission numeric, is_wholesale boolean
  );

  -- Hold the stock. The product rows are still locked from checkout_compute.
  PERFORM public.checkout_move_stock('session', v_session_id, -1);

  RETURN v_quote || jsonb_build_object(
    'session_id', v_session_id,
    'order_number', v_order_number,
    'expires_at', now() + interval '30 minutes'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_begin(uuid, jsonb, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_begin(uuid, jsonb, text, jsonb) TO authenticated;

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
      SELECT product_id, variant_id, sum(quantity)::integer AS quantity
      FROM public.checkout_session_items
      WHERE session_id = p_session_id AND product_id IS NOT NULL
      GROUP BY product_id, variant_id
    ) x
    LEFT JOIN public.products p ON p.id = x.product_id
    LEFT JOIN public.product_variants v ON v.id = x.variant_id
    WHERE p.id IS NULL
       OR (x.variant_id IS NOT NULL AND (v.id IS NULL OR v.stock_quantity < x.quantity))
       OR (x.variant_id IS NULL AND COALESCE(p.stock_quantity, 0) < x.quantity)
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.checkout_sessions
      SET status = 'failed', payment_intent_id = COALESCE(p_payment_intent_id, payment_intent_id)
      WHERE id = p_session_id;
      RETURN jsonb_build_object('ok', false, 'code', 'OUT_OF_STOCK');
    END IF;

    PERFORM public.checkout_move_stock('session', p_session_id, -1);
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
    order_id, product_id, variant_id, supplier_id, product_name, product_sku, quantity,
    unit_price, subtotal, supplier_amount, platform_commission, is_wholesale
  )
  SELECT
    v_order_id, i.product_id, i.variant_id, i.supplier_id, i.product_name, i.product_sku,
    i.quantity, i.unit_price, i.subtotal, i.supplier_amount, i.platform_commission, i.is_wholesale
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

CREATE OR REPLACE FUNCTION public.restore_stock_on_order_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status IN ('pending', 'processing', 'confirmed') THEN
    PERFORM public.checkout_move_stock('order', NEW.id, 1);
  END IF;

  RETURN NEW;
END;
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- 5. Wholesale-only products are hidden from retail customers
-- ────────────────────────────────────────────────────────────────────────────
-- Seen by: business accounts, admins and the supplier who owns the product.
-- Not seen by: visitors who are not signed in, personal accounts, other
-- suppliers. A RESTRICTIVE policy narrows whatever the existing policies allow,
-- so every list, search and product page follows it without app changes.

CREATE OR REPLACE FUNCTION public.can_view_wholesale_only(p_supplier_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
COST 1000
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.profiles
           WHERE id = auth.uid() AND role IN ('b2b', 'admin')
         )
      OR EXISTS (
           SELECT 1 FROM public.suppliers
           WHERE id = p_supplier_id AND user_id = auth.uid()
         );
$$;

GRANT EXECUTE ON FUNCTION public.can_view_wholesale_only(uuid) TO anon, authenticated;

DROP POLICY IF EXISTS "Wholesale-only products are for business accounts" ON public.products;
CREATE POLICY "Wholesale-only products are for business accounts"
  ON public.products AS RESTRICTIVE FOR SELECT
  TO anon, authenticated
  USING (
    selling_mode IS DISTINCT FROM 'wholesale'
    OR public.can_view_wholesale_only(supplier_id)
  );
