'use client';

/**
 * Web port of mobile `app/checkout.tsx`.
 *
 * Placing an order is decided on the server, not here:
 *   checkout_begin (prices the cart, checks minimums + stock, holds the stock)
 *   -> create-payment-intent (charges the server's total)
 *   -> confirmCardPayment
 *   -> complete-checkout (verifies the payment with Stripe, creates the order)
 * The browser never sends a price or writes an order row. The figures on this
 * screen come from `checkout_quote`, the same calculation the charge uses.
 *
 * Schema notes (verified against the mobile source, migrations are stale):
 *  - `payments` uses payment_gateway + payment_method (no stripe intent column)
 *  - `supplier_shipping_rates` uses shipping_charge / delivery_time_days / is_active
 *  - `orders` carries vat_amount + shipping_country_id
 *  - order_items split: 6% platform commission for wholesale (B2B) / 11% for retail (B2C)
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js';
import { motion } from 'framer-motion';
import { AlertTriangle, CreditCard, Globe, MapPin, ShoppingBag } from 'lucide-react';
import Link from 'next/link';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { getStripe } from '@/lib/stripe';
import { useCart } from '@/providers/CartProvider';
import { useLanguage } from '@/providers/LanguageProvider';
import { useCurrency } from '@/providers/CurrencyProvider';
import { useToast } from '@/providers/ToastProvider';
import { getCartVariants, clearCartVariants } from '@/lib/cart-variants';
import {
  Button,
  EmptyState,
  Input,
  Select,
  Skeleton,
  VisaLogo,
  MastercardLogo,
  AmexLogo,
  StripeLogo,
  ApplePayLogo,
  GooglePayLogo,
} from '@/components/ui';
import { CheckoutSuccess } from '@/components/checkout/CheckoutSuccess';
import { OrderTotals } from '@/components/checkout/OrderTotals';
import { SupplierPackageList } from '@/components/checkout/SupplierPackageList';
import {
  type CheckoutCartRow,
  type ShippingAddress,
  type SupplierPackage,
  type SupplierRateMap,
} from '@/components/checkout/types';
import type { Country } from '@/types/database';
import { supplierShipsTo, type SupplierShippingScope } from '@shared/constants/ShippingRegions';

const CART_SELECT = `
  id, product_id, variant_id, quantity,
  products (
    id, name, b2c_price, b2b_price, currency, supplier_id, shipping_cost,
    suppliers (id, business_name, user_id)
  ),
  product_variants (id, name)
`;

/**
 * Distinct `products.currency` codes in the cart, in first-seen order.
 *
 * One order carries exactly one currency: it is what Stripe charges and what
 * gets written to `orders.currency` (and read back by `order_items` /
 * `payments`, which have no currency of their own). Line prices from products
 * in different currencies therefore cannot be summed into a subtotal, and no
 * single code on the order would be right for all of them — such a cart has to
 * be split rather than charged.
 */
function cartCurrencies(rows: CheckoutCartRow[]): string[] {
  return [
    ...new Set(
      rows
        .map((row) => row.products?.currency)
        .filter((code): code is string => Boolean(code))
        .map((code) => code.toUpperCase())
    ),
  ];
}

/** What `checkout_quote` / `checkout_begin` return (amounts in the order currency). */
type CheckoutQuote = {
  ok: boolean;
  errors?: { code: string; message: string; product_id?: string }[];
  currency: string;
  lines?: {
    product_id: string;
    variant_id?: string | null;
    product_name: string;
    quantity: number;
    unit_price: number;
    subtotal: number;
  }[];
  suppliers?: { supplier_id: string | null; shipping_fee: number; delivery_days: number | null }[];
  subtotal: number;
  shipping_fee: number;
  vat_amount: number;
  total: number;
};

/** The colour / size picked per product, in the shape the server expects. */
function variantSelections() {
  return getCartVariants().map((v) => ({
    product_id: v.productId,
    color: v.color ?? '',
    size: v.size ?? '',
    quantity: v.quantity,
  }));
}

/** The `error` text an edge function returned alongside a non-2xx status. */
async function functionErrorMessage(error: unknown): Promise<string | null> {
  if (!error) return null;
  try {
    const context = (error as { context?: Response }).context;
    const body = context ? await context.clone().json() : null;
    if (body?.error) return String(body.error);
  } catch {
    // not JSON — fall through to the generic message
  }
  return error instanceof Error ? error.message : null;
}

export default function CheckoutForm({
  isB2B = false,
  initialAddress = null,
}: {
  isB2B?: boolean;
  /** profiles.address (jsonb) — mobile prefills the form from it. */
  initialAddress?: Partial<ShippingAddress> | null;
}) {
  const { t } = useLanguage();
  const [cartItems, setCartItems] = useState<CheckoutCartRow[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        setLoading(false);
        return;
      }

      const [{ data: items }, { data: countryList }] = await Promise.all([
        supabase.from('cart_items').select(CART_SELECT).eq('user_id', user.id),
        // `countries.is_active` is `boolean DEFAULT true` with no NOT NULL, so a
        // NULL row is active-by-default — `.eq(true)` would hide it.
        supabase.from('countries').select('*').not('is_active', 'is', false).order('name'),
      ]);

      setCartItems((items as unknown as CheckoutCartRow[]) ?? []);
      setCountries((countryList as Country[]) ?? []);
      setLoading(false);
    };

    void load();
  }, []);

  if (loading) {
    return (
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex flex-col gap-4">
          <Skeleton className="h-48 w-full rounded-2xl" />
          <Skeleton className="h-32 w-full rounded-2xl" />
        </div>
        <Skeleton className="h-72 w-full rounded-2xl" />
      </div>
    );
  }

  if (cartItems.length === 0) {
    return (
      <EmptyState
        icon={<ShoppingBag size={26} />}
        title={t.yourCartIsEmpty ?? 'Your cart is empty'}
        message={t.startAddingItems ?? 'Start adding items from the shop'}
        action={
          <Link
            href="/shop"
            className="inline-flex h-11 items-center justify-center rounded-xl bg-secondary px-5 text-xl font-bold text-white transition-colors hover:bg-secondary-dark"
          >
            {t.browseShop ?? 'Browse Shop'}
          </Link>
        }
      />
    );
  }

  /*
    A mixed-currency cart cannot be charged: see `cartCurrencies` above. Block
    it here — before Stripe is even initialized — rather than silently billing
    everything in the first line's currency.
  */
  const currencies = cartCurrencies(cartItems);

  if (currencies.length > 1) {
    return <MixedCurrencyBlock currencies={currencies} />;
  }

  return (
    <Elements stripe={getStripe()}>
      <CheckoutInner
        cartItems={cartItems}
        countries={countries}
        isB2B={isB2B}
        initialAddress={initialAddress}
      />
    </Elements>
  );
}

/** Explains the split the shopper has to make, naming the currencies involved. */
function MixedCurrencyBlock({ currencies }: { currencies: string[] }) {
  const { t } = useLanguage();

  return (
    <div className="space-y-5">
      <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">
        {t.checkout ?? 'Checkout'}
      </h1>

      <section className="rounded-2xl border border-error bg-error/10 p-5">
        <div className="flex items-start gap-3">
          <AlertTriangle size={20} className="mt-0.5 shrink-0 text-error" />
          <div className="min-w-0 space-y-2">
            <h2 className="text-2xl font-bold text-error">
              Your cart mixes {currencies.length} currencies
            </h2>
            <p className="text-md leading-6 text-content-secondary">
              These items are priced in{' '}
              <span className="font-bold text-content-primary">{currencies.join(', ')}</span>. One
              order can only be charged in a single currency, and amounts in different currencies
              cannot be added together — so this cart cannot be paid for in one go.
            </p>
            <p className="text-md leading-6 text-content-secondary">
              Please place a separate order per currency: go back to your cart, keep the items of
              one currency, and check out. Then repeat for the rest.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/cart"
            className="inline-flex h-11 items-center justify-center rounded-xl bg-secondary px-5 text-xl font-bold text-white transition-colors hover:bg-secondary-dark"
          >
            Back to Cart
          </Link>
          <Link
            href="/shop"
            className="inline-flex h-11 items-center justify-center rounded-xl border border-edge bg-surface px-5 text-xl font-bold text-content-primary transition-colors hover:bg-surface-page"
          >
            Continue Shopping
          </Link>
        </div>
      </section>
    </div>
  );
}

function CheckoutInner({
  cartItems,
  countries,
  isB2B,
  initialAddress,
}: {
  cartItems: CheckoutCartRow[];
  countries: Country[];
  isB2B: boolean;
  initialAddress: Partial<ShippingAddress> | null;
}) {
  const { t } = useLanguage();
  const { currency: activeCurrency, formatPrice } = useCurrency();
  const { toast } = useToast();
  const { clear, refresh } = useCart();
  const stripe = useStripe();
  const elements = useElements();

  const [address, setAddress] = useState<ShippingAddress>({
    street: initialAddress?.street ?? '',
    city: initialAddress?.city ?? '',
    state: initialAddress?.state ?? '',
    zipCode: initialAddress?.zipCode ?? '',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof ShippingAddress | 'country', string>>>({});
  const [countryId, setCountryId] = useState('');
  const [supplierRates, setSupplierRates] = useState<SupplierRateMap>({});
  /** Per supplier: worldwide, or the list of countries they ship to. */
  const [supplierScopes, setSupplierScopes] = useState<Record<string, SupplierShippingScope>>({});
  const [calculatingRates, setCalculatingRates] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<{
    id: string | null;
    number: string;
    total: number;
    currency: string;
    /** Post-charge bookkeeping that did not land — shown as a warning. */
    issues: string[];
  } | null>(null);

  const selectedCountry = useMemo(
    () => countries.find((c) => c.id === countryId) ?? null,
    [countries, countryId]
  );

  /* ── Where each supplier in the cart ships ───────────────────────────── */
  useEffect(() => {
    const supplierIds = [
      ...new Set(cartItems.map((row) => row.products?.supplier_id).filter(Boolean)),
    ] as string[];

    if (supplierIds.length === 0) return;

    let cancelled = false;

    const run = async () => {
      const supabase = createClient();
      // Kept out of the cart query on purpose: if these columns are missing
      // (migration 20261207000000 not applied) the error must not empty the
      // cart — suppliers then simply count as shipping worldwide.
      const { data, error: scopeError } = await supabase
        .from('suppliers')
        .select('id, ships_worldwide, ship_to_country_ids')
        .in('id', supplierIds);

      if (cancelled || scopeError) return;

      const map: Record<string, SupplierShippingScope> = {};
      (data ?? []).forEach((row) => {
        map[row.id] = {
          ships_worldwide: row.ships_worldwide,
          ship_to_country_ids: row.ship_to_country_ids,
        };
      });
      setSupplierScopes(map);
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [cartItems]);

  /* ── Shipping rates per supplier for the chosen destination ──────────── */
  useEffect(() => {
    if (!selectedCountry) {
      setSupplierRates({});
      return;
    }

    const supplierIds = [
      ...new Set(cartItems.map((row) => row.products?.supplier_id).filter(Boolean)),
    ] as string[];

    if (supplierIds.length === 0) return;

    let cancelled = false;
    setCalculatingRates(true);

    const run = async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from('supplier_shipping_rates')
        .select('supplier_id, shipping_charge, delivery_time_days')
        .eq('country_id', selectedCountry.id)
        .eq('is_active', true)
        .in('supplier_id', supplierIds);

      if (cancelled) return;

      const map: SupplierRateMap = {};
      (data ?? []).forEach((rate) => {
        map[rate.supplier_id] = {
          charge: rate.shipping_charge,
          deliveryDays: rate.delivery_time_days ?? null,
        };
      });

      setSupplierRates(map);
      setCalculatingRates(false);
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [selectedCountry, cartItems]);

  /* ── The server's own pricing of this cart ───────────────────────────── */
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const orderCurrency = activeCurrency?.code ?? 'USD';

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      // The generated Database type does not declare this function.
      const supabase = createClient() as unknown as SupabaseClient;
      const { data, error: quoteError } = await supabase.rpc('checkout_quote', {
        p_country_id: countryId || null,
        p_currency: orderCurrency,
        p_variants: variantSelections(),
      });

      if (cancelled) return;
      setQuote(quoteError ? null : (data as CheckoutQuote));
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [countryId, orderCurrency, cartItems]);

  /*
    Every amount on this screen is rendered by formatPrice(), which multiplies a
    base (USD) figure by the display rate. The quote is already in the order
    currency, so its figures are divided by that same rate first — the two
    cancel out and the buyer sees exactly what the server will charge.
  */
  const displayRate = activeCurrency?.rate || 1;
  const toBase = useCallback((amount: number) => amount / displayRate, [displayRate]);

  /** Server price for the line; the client-side figure only until it arrives. */
  const unitPrice = useCallback(
    (row: CheckoutCartRow) => {
      const line = quote?.lines?.find(
        (l) => l.product_id === row.product_id && (l.variant_id ?? null) === (row.variant_id ?? null)
      );
      if (line) return toBase(line.unit_price);

      const p = row.products;
      if (!p) return 0;
      if (isB2B && p.b2b_price) return p.b2b_price;
      return p.b2c_price ?? 0;
    },
    [isB2B, quote, toBase]
  );

  /* ── One package per supplier ────────────────────────────────────────── */
  const packages = useMemo<SupplierPackage[]>(() => {
    const map = new Map<string, SupplierPackage>();

    for (const row of cartItems) {
      if (!row.products) continue;

      const supplierId = row.products.supplier_id || 'unknown';
      let pkg = map.get(supplierId);

      if (!pkg) {
        const rate = selectedCountry ? supplierRates[supplierId] : undefined;
        pkg = {
          supplierId,
          supplierName: row.products.suppliers?.business_name ?? 'Global Supplier',
          items: [],
          shippingFee: rate ? rate.charge : 0,
          deliveryDays: rate ? rate.deliveryDays : null,
          hasRate: Boolean(rate),
          shipsToDestination: supplierShipsTo(supplierScopes[supplierId], selectedCountry?.id),
        };
        map.set(supplierId, pkg);
      }

      pkg.items.push(row);

      // No configured rate for this country -> fall back to per-product cost.
      if (!pkg.hasRate) {
        pkg.shippingFee += (row.products.shipping_cost ?? 0) * row.quantity;
      }
    }

    const result = Array.from(map.values());

    // The server's shipping figure per supplier replaces the estimate.
    for (const pkg of result) {
      const quoted = quote?.suppliers?.find((s) => s.supplier_id === pkg.supplierId);
      if (quoted) pkg.shippingFee = toBase(quoted.shipping_fee);
    }

    return result;
  }, [cartItems, selectedCountry, supplierRates, supplierScopes, quote, toBase]);

  /** Suppliers in the cart that do not deliver to the chosen country. */
  const blockedPackages = packages.filter((pkg) => !pkg.shipsToDestination);

  // Client-side estimate, shown only for the moment before the quote arrives.
  const estSubtotal = cartItems.reduce((sum, row) => sum + unitPrice(row) * row.quantity, 0);
  const estShipping = packages.reduce((sum, pkg) => sum + pkg.shippingFee, 0);
  const vatIncluded = selectedCountry?.vat_type === 'included';
  const estVat =
    selectedCountry && !vatIncluded ? (estSubtotal * selectedCountry.vat_percentage) / 100 : 0;

  const hasQuote = quote != null && typeof quote.total === 'number' && (quote.lines?.length ?? 0) > 0;
  const subtotal = hasQuote ? toBase(quote.subtotal) : estSubtotal;
  const shippingFee = hasQuote ? toBase(quote.shipping_fee) : estShipping;
  const vatAmount = hasQuote ? toBase(quote.vat_amount) : estVat;
  const total = hasQuote ? toBase(quote.total) : estSubtotal + estShipping + estVat;
  const currency = orderCurrency;

  /** Why the server would refuse this cart right now (minimums, stock, …). */
  const quoteProblems = (quote?.errors ?? []).filter((e) => e.code !== 'EMPTY_CART');

  /*
    The parent blocks a mixed-currency cart before rendering this form, so this
    is only a backstop: `subtotal`/`total` above sum line prices across every
    cart line, and `currency` is the single code sent to Stripe and written to
    orders / order_items / payments. If they ever disagree, refuse to charge.
  */
  const mixedCurrencies = cartCurrencies(cartItems);

  const validate = () => {
    const next: typeof errors = {};
    if (!address.street.trim()) next.street = t.required ?? 'Required';
    if (!address.city.trim()) next.city = t.required ?? 'Required';
    if (!address.state.trim()) next.state = t.required ?? 'Required';
    if (!address.zipCode.trim()) next.zipCode = t.required ?? 'Required';
    if (!selectedCountry) next.country = t.required ?? 'Required';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handlePlaceOrder = async () => {
    setError(null);

    if (mixedCurrencies.length > 1) {
      setError(
        `Your cart mixes ${mixedCurrencies.join(', ')}. One order can only be charged in a single currency — please order the items of each currency separately.`
      );
      return;
    }

    if (!validate() || !selectedCountry) {
      setError('Please complete the shipping address and select a destination country.');
      return;
    }
    if (blockedPackages.length > 0) {
      setError(
        `${blockedPackages.map((pkg) => pkg.supplierName).join(', ')} ${
          blockedPackages.length === 1 ? 'does' : 'do'
        } not ship to ${selectedCountry.name}. Remove those items from your cart or choose another destination country.`
      );
      return;
    }
    if (!stripe || !elements) {
      setError('Payment gateway is still initializing. Please wait a moment and try again.');
      return;
    }

    const cardElement = elements.getElement(CardElement);
    if (!cardElement) {
      setError('Please enter your card details in the payment section.');
      return;
    }

    setPlacing(true);

    // The generated Database type does not declare the checkout functions.
    const supabase = createClient() as unknown as SupabaseClient;
    let sessionId: string | null = null;
    let charged = false;

    try {
      // 1. The server prices the cart, checks minimums and stock, and holds
      //    the stock while the card is charged.
      const { data: begun, error: beginError } = await supabase.rpc('checkout_begin', {
        p_country_id: selectedCountry.id,
        p_address: address,
        p_currency: orderCurrency,
        p_variants: variantSelections(),
      });

      if (beginError) throw new Error(beginError.message);

      const session = begun as CheckoutQuote & { session_id?: string; order_number?: string };
      if (!session?.ok || !session.session_id) {
        setQuote(session ?? null);
        throw new Error(
          (session?.errors ?? []).map((e) => e.message).join(' ') ||
            'Your cart could not be checked out. Please review it and try again.'
        );
      }
      sessionId = session.session_id;

      // 2. A payment for exactly the server's total.
      const { data: intentData, error: intentError } = await supabase.functions.invoke(
        'create-payment-intent',
        { body: { checkout_session_id: sessionId } }
      );

      if (intentError || !intentData?.clientSecret) {
        throw new Error(
          (await functionErrorMessage(intentError)) ?? 'Failed to initialize payment'
        );
      }

      const { error: confirmError } = await stripe.confirmCardPayment(intentData.clientSecret, {
        payment_method: { card: cardElement },
      });

      if (confirmError) {
        throw new Error(confirmError.message ?? 'Payment failed');
      }
      charged = true;

      // 3. The server confirms the payment with Stripe and creates the order.
      const { data: completed, error: completeError } = await supabase.functions.invoke(
        'complete-checkout',
        { body: { checkout_session_id: sessionId } }
      );

      if (completeError || !completed?.order_id) {
        const detail = await functionErrorMessage(completeError);
        // Refunded because the goods sold out mid-payment: say exactly that.
        if (detail && /refunded/i.test(detail)) throw new Error(detail);

        // Paid, but the confirmation did not come back. The order is created
        // from Stripe's own notification, so do not ask the buyer to pay again.
        clear();
        clearCartVariants();
        void refresh();
        setPlaced({
          id: null,
          number: session.order_number ?? '',
          total: session.total,
          currency: session.currency,
          issues: [
            'your payment went through, but the order confirmation is taking longer than usual — it will appear under Orders shortly',
          ],
        });
        return;
      }

      clear();
      clearCartVariants();
      void refresh();

      setPlaced({
        id: completed.order_id,
        number: completed.order_number ?? session.order_number ?? '',
        total: session.total,
        currency: session.currency,
        issues: [],
      });
    } catch (err) {
      // Not charged: give the held stock back straight away.
      if (sessionId && !charged) {
        void supabase.rpc('checkout_cancel', { p_session_id: sessionId });
      }

      const msg = err instanceof Error ? err.message : 'Something went wrong';
      setError(msg);
      toast({
        title: 'Payment Failed',
        message: msg,
        kind: 'error',
      });
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } finally {
      setPlacing(false);
    }
  };

  if (placed) {
    return (
      <CheckoutSuccess
        orderId={placed.id}
        orderNumber={placed.number}
        total={placed.total}
        currency={placed.currency}
        issues={placed.issues}
      />
    );
  }

  return (
    <div className="space-y-5">
      <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">
        {t.checkout ?? 'Checkout'}
      </h1>

      {error && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-error bg-error/10 px-3.5 py-2.5 text-md font-bold text-error"
        >
          {error}
        </motion.div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="flex flex-col gap-5">
          {/* Shipping address + destination country */}
          <motion.section
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="rounded-2xl border border-edge bg-surface p-5"
          >
            <div className="mb-4 flex items-center gap-2">
              <MapPin size={18} className="text-primary" />
              <h2 className="text-2xl font-bold text-content-primary">
                {t.shippingAddress ?? 'Shipping Address'}
              </h2>
            </div>

            <div className="flex flex-col gap-3">
              <Select
                label={t.country ?? 'Destination Country'}
                value={countryId}
                error={errors.country}
                onChange={(e) => {
                  setCountryId(e.target.value);
                  setErrors((prev) => ({ ...prev, country: undefined }));
                }}
              >
                <option value="">Select destination country…</option>
                {countries.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </Select>

              {selectedCountry && (
                <p className="flex items-center gap-1.5 text-sm font-bold text-content-tertiary">
                  <Globe size={13} className="shrink-0" />
                  {vatIncluded
                    ? `VAT ${selectedCountry.vat_percentage}% is already included in the listed prices.`
                    : `VAT ${selectedCountry.vat_percentage}% will be added to the total.`}
                </p>
              )}

              <Input
                label={t.streetAddress ?? 'Street Address'}
                value={address.street}
                error={errors.street}
                onChange={(e) => {
                  setAddress((a) => ({ ...a, street: e.target.value }));
                  setErrors((prev) => ({ ...prev, street: undefined }));
                }}
              />
              <Input
                label={t.city ?? 'City'}
                value={address.city}
                error={errors.city}
                onChange={(e) => {
                  setAddress((a) => ({ ...a, city: e.target.value }));
                  setErrors((prev) => ({ ...prev, city: undefined }));
                }}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={t.state ?? 'State'}
                  value={address.state}
                  error={errors.state}
                  onChange={(e) => {
                    setAddress((a) => ({ ...a, state: e.target.value }));
                    setErrors((prev) => ({ ...prev, state: undefined }));
                  }}
                />
                <Input
                  label={t.zipCode ?? 'ZIP Code'}
                  value={address.zipCode}
                  error={errors.zipCode}
                  onChange={(e) => {
                    setAddress((a) => ({ ...a, zipCode: e.target.value }));
                    setErrors((prev) => ({ ...prev, zipCode: undefined }));
                  }}
                />
              </div>
            </div>
          </motion.section>

          {/* Payment */}
          <motion.section
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0, transition: { delay: 0.05 } }}
            className="rounded-2xl border border-edge bg-surface p-5"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CreditCard size={18} className="text-primary" />
                <h2 className="text-2xl font-bold text-content-primary">
                  {t.paymentMethod ?? 'Payment Method'}
                </h2>
              </div>
              <div className="flex items-center gap-1.5">
                <VisaLogo className="h-6 w-9 rounded" />
                <MastercardLogo className="h-6 w-9 rounded" />
                <AmexLogo className="h-6 w-9 rounded" />
                <StripeLogo className="h-6 w-9 rounded" />
                <ApplePayLogo className="h-6 w-9 rounded" />
                <GooglePayLogo className="h-6 w-9 rounded" />
              </div>
            </div>

            <div className="min-h-[52px] rounded-xl border-[1.5px] border-edge bg-surface-page px-3.5 py-3.5 focus-within:border-primary">
              <CardElement
                options={{
                  style: {
                    base: {
                      fontSize: '15px',
                      color: '#1F2937',
                      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                      '::placeholder': {
                        color: '#9CA3AF',
                      },
                    },
                    invalid: {
                      color: '#EF4444',
                    },
                  },
                }}
              />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-sm text-content-tertiary">
              <p>
                {t.creditDebitCard ?? 'Credit/Debit Card, Apple Pay & Google Pay'} — processed securely by Stripe.
              </p>
              <span className="font-semibold text-success">256-bit Encrypted</span>
            </div>

            {error && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-error bg-error/10 p-3 text-md font-bold text-error">
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-error" />
                <span>{error}</span>
              </div>
            )}
          </motion.section>
        </div>

        {/* Order summary: per-supplier packages + totals */}
        <motion.aside
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0, transition: { delay: 0.1 } }}
          className="flex flex-col gap-4 rounded-2xl border border-edge bg-surface p-5 lg:sticky lg:top-6"
        >
          <h2 className="text-2xl font-bold text-content-primary">
            {t.orderSummary ?? 'Order Summary'}
          </h2>

          <SupplierPackageList
            packages={packages}
            currency={currency}
            unitPrice={unitPrice}
            calculating={calculatingRates}
            destinationName={selectedCountry?.name}
          />

          <OrderTotals
            currency={currency}
            subtotal={subtotal}
            shippingFee={shippingFee}
            vatAmount={vatAmount}
            total={total}
            country={selectedCountry}
          />

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-error bg-error/10 p-3 text-sm font-bold text-error">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-error" />
              <span>{error}</span>
            </div>
          )}

          {quoteProblems.length > 0 && (
            <ul className="space-y-1 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm font-bold text-warning">
              {quoteProblems.map((problem, i) => (
                <li key={`${problem.code}-${i}`} className="flex items-start gap-2">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                  <span>{problem.message}</span>
                </li>
              ))}
            </ul>
          )}

          <Button
            size="lg"
            fullWidth
            loading={placing}
            disabled={
              placing ||
              calculatingRates ||
              !stripe ||
              mixedCurrencies.length > 1 ||
              quoteProblems.length > 0
            }
            onClick={() => void handlePlaceOrder()}
          >
            {placing
              ? (t.placeOrder ?? 'Place Order')
              : `${t.placeOrder ?? 'Place Order'} · ${formatPrice(total)}`}
          </Button>

          <p className="text-center text-2xs font-bold uppercase tracking-[0.5px] text-content-tertiary">
            Shown in {currency}
          </p>
        </motion.aside>
      </div>
    </div>
  );
}
