-- ============================================================================
-- Suppliers receive their orders + get notified, with no admin step in between
-- ============================================================================
-- Safe to run more than once (and safe to paste into the Supabase SQL editor).
--
-- Problem 1: suppliers could not see any order.
--   Every supplier screen reads `order_items` and embeds the parent `orders`
--   row. Migration 20260115173800 dropped the only policy that let a supplier
--   SELECT from `orders` (it recursed: orders -> order_items -> orders). With no
--   policy the embed comes back NULL and the screens skip the row, so the order
--   list, order detail, dashboard and analytics all showed nothing.
--
-- Problem 2: the supplier's "New Order" notification depended on a trigger
--   from 20261110 that may not be applied, plus a best-effort insert from the
--   buyer's browser. Both are replaced by one trigger below.

-- 1. Non-recursive supplier access to orders ---------------------------------
-- SECURITY DEFINER so the lookup bypasses RLS on order_items; that is what
-- breaks the orders <-> order_items policy recursion.
CREATE OR REPLACE FUNCTION public.supplier_has_order(p_order_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.order_items oi
    JOIN public.suppliers s ON s.id = oi.supplier_id
    WHERE oi.order_id = p_order_id
      AND s.user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.supplier_has_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.supplier_has_order(uuid) TO authenticated;

DROP POLICY IF EXISTS "Suppliers can view orders with their products" ON public.orders;
DROP POLICY IF EXISTS "Suppliers can view orders containing their items" ON public.orders;
CREATE POLICY "Suppliers can view orders containing their items"
  ON public.orders FOR SELECT
  TO authenticated
  USING (public.supplier_has_order(id));

-- Suppliers read their own line items (re-asserted in case it is missing).
DROP POLICY IF EXISTS "Suppliers can view their order items" ON public.order_items;
CREATE POLICY "Suppliers can view their order items"
  ON public.order_items FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.suppliers
      WHERE suppliers.id = order_items.supplier_id
        AND suppliers.user_id = auth.uid()
    )
  );

-- 2. One "New Order" notification per supplier per order ---------------------
-- Statement-level, so an order with several of a supplier's products produces
-- a single notification listing them, instead of one per line item.
CREATE OR REPLACE FUNCTION public.notify_suppliers_on_new_order_items()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.notifications (user_id, title, message, type, payload)
  SELECT
    s.user_id,
    'New Order Received',
    'Order #' || COALESCE(o.order_number, '') || ' received for: ' ||
      LEFT(string_agg(ni.product_name || ' (x' || ni.quantity || ')', ', '), 120),
    'new_order',
    jsonb_build_object(
      'order_id', ni.order_id,
      'order_number', o.order_number,
      'supplier_id', s.id
    )
  FROM new_items ni
  JOIN public.suppliers s ON s.id = ni.supplier_id
  JOIN public.orders o ON o.id = ni.order_id
  WHERE s.user_id IS NOT NULL
  GROUP BY s.id, s.user_id, ni.order_id, o.order_number;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A notification problem must never roll back a paid order.
  RAISE WARNING 'notify_suppliers_on_new_order_items failed: %', SQLERRM;
  RETURN NULL;
END;
$$;

-- Replaces the per-row trigger from 20261110.
DROP TRIGGER IF EXISTS on_new_order_item_notify_supplier ON public.order_items;
DROP TRIGGER IF EXISTS on_new_order_items_notify_suppliers ON public.order_items;
CREATE TRIGGER on_new_order_items_notify_suppliers
  AFTER INSERT ON public.order_items
  REFERENCING NEW TABLE AS new_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.notify_suppliers_on_new_order_items();

-- 3. Drop duplicate "New Order" notifications --------------------------------
-- Already-installed mobile builds still insert their own supplier notification
-- from the buyer's device right after checkout. Skip any `new_order` row for a
-- user who already has one for the same order.
CREATE OR REPLACE FUNCTION public.skip_duplicate_new_order_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.notifications n
    WHERE n.user_id = NEW.user_id
      AND n.type = 'new_order'
      AND n.payload->>'order_id' = NEW.payload->>'order_id'
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS skip_duplicate_new_order_notification ON public.notifications;
CREATE TRIGGER skip_duplicate_new_order_notification
  BEFORE INSERT ON public.notifications
  FOR EACH ROW
  WHEN (NEW.type = 'new_order' AND NEW.payload ? 'order_id')
  EXECUTE FUNCTION public.skip_duplicate_new_order_notification();

-- 4. Live toasts: make sure notifications are on the realtime publication ----
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END $$;
