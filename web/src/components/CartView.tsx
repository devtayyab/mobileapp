'use client';

/**
 * Web port of mobile `app/(tabs)/cart.tsx`.
 *
 * Parity checklist:
 *  - line rows with product image / name / unit price / per-line subtotal
 *  - quantity +/- with a hard stock limit guard (mobile alerts, we toast)
 *  - remove line
 *  - Each buyer sees one price only (wholesale for B2B, retail otherwise)
 *  - guest sign-in prompt (never an error), empty state, checkout CTA
 *
 * `cart_items` is the source of truth; mutations go through CartProvider so the
 * header badge stays in sync (and because cart_items.price is NOT NULL).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, ShoppingBag, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useCart } from '@/providers/CartProvider';
import { useCurrency } from '@/providers/CurrencyProvider';
import { useLanguage } from '@/providers/LanguageProvider';
import { useToast } from '@/providers/ToastProvider';
import { Button, EmptyState, QuantityStepper, SkeletonRows } from '@/components/ui';
import { getVariantsForProduct, getProductUrlWithVariant } from '@/lib/cart-variants';
import { SmartImage } from '@/components/ui/SmartImage';
import { purchaseTerms, type PriceTier, type PricedVariant } from '@shared/lib/pricing';

type CartProduct = {
  id: string;
  name: string;
  b2c_price: number | null;
  b2b_price: number | null;
  selling_mode: string | null;
  currency: string;
  stock_quantity: number;
  moq: number | null;
  b2c_moq: number | null;
  product_images: Array<{ image_url: string; is_primary: boolean; display_order: number }> | null;
};

type CartRow = {
  id: string;
  product_id: string;
  variant_id: string | null;
  quantity: number;
  products: CartProduct | null;
  product_variants: PricedVariant | null;
};

const CART_SELECT = `
  id, product_id, variant_id, quantity,
  products (
    id, name, b2c_price, b2b_price, selling_mode, currency, stock_quantity, moq, b2c_moq,
    product_images (image_url, is_primary, display_order)
  ),
  product_variants (id, name, sku, stock_quantity, b2c_price, b2b_price, image_url, is_active)
`;

export default function CartView({
  userId,
  isB2B,
}: {
  userId: string | null;
  isB2B: boolean;
}) {
  const router = useRouter();
  const { t, language } = useLanguage();
  /*
    Catalog prices are stored in USD and `formatPrice` converts them into the
    viewer's selected display currency, so the footer label has to name that
    display currency — printing the stored `products.currency` code under a
    converted number would contradict it.
  */
  const { currency: displayCurrency, formatPrice } = useCurrency();
  const { toast } = useToast();
  const { updateQuantity, removeItem, refresh } = useCart();

  const [rows, setRows] = useState<CartRow[]>([]);
  const [loading, setLoading] = useState(Boolean(userId));
  const [tiers, setTiers] = useState<PriceTier[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) {
      setRows([]);
      setLoading(false);
      return;
    }

    const supabase = createClient();
    const { data, error } = await supabase
      .from('cart_items')
      .select(CART_SELECT)
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      toast({ title: t.error ?? 'Error', message: error.message, kind: 'error' });
    }

    const loaded = (data as unknown as CartRow[]) ?? [];
    const productIds = [...new Set(loaded.map((row) => row.product_id))];

    // Wholesale price levels of everything in the cart.
    if (productIds.length > 0) {
      const { data: tierRows } = await supabase
        .from('product_price_tiers')
        .select('product_id, variant_id, min_quantity, unit_price')
        .in('product_id', productIds);
      setTiers((tierRows as (PriceTier & { product_id: string })[] | null) ?? []);
    } else {
      setTiers([]);
    }

    setRows(loaded);
    setLoading(false);
  }, [userId, t.error, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Quantity of each product across all its variation rows. */
  const totalByProduct = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of rows) totals.set(row.product_id, (totals.get(row.product_id) ?? 0) + row.quantity);
    return totals;
  }, [rows]);

  /**
   * Price and minimum for a row, by the same rules the server uses at
   * checkout: counted on the product's total quantity in the cart.
   */
  const termsOf = useCallback(
    (row: CartRow) => {
      if (!row.products) return null;
      const productTiers = (tiers as (PriceTier & { product_id?: string })[]).filter(
        (tier) => tier.product_id === row.product_id
      );
      return purchaseTerms(
        row.products,
        productTiers,
        isB2B,
        totalByProduct.get(row.product_id) ?? row.quantity,
        row.product_variants
      );
    },
    [isB2B, tiers, totalByProduct]
  );

  const priceOf = useCallback((row: CartRow) => termsOf(row)?.unitPrice ?? 0, [termsOf]);

  /** What is wrong with a row, if anything; checkout refuses the same things. */
  const problemOf = useCallback(
    (row: CartRow): string | null => {
      const terms = termsOf(row);
      if (!terms) return 'This product is no longer available';
      if (row.variant_id && (!row.product_variants || row.product_variants.is_active === false)) {
        return 'This option is no longer available';
      }
      if (!terms.purchasable) return terms.reason;
      const total = totalByProduct.get(row.product_id) ?? row.quantity;
      if (total < terms.minQuantity) {
        return `Minimum order: ${terms.minQuantity} units${row.variant_id ? ' in total' : ''}`;
      }
      return null;
    },
    [termsOf, totalByProduct]
  );

  const stockOf = (row: CartRow) =>
    row.variant_id ? (row.product_variants?.stock_quantity ?? 0) : (row.products?.stock_quantity ?? 0);

  const imageOf = (row: CartRow) => {
    // The picture of the chosen variation, when it has one.
    if (row.product_variants?.image_url) return row.product_variants.image_url;
    const images = row.products?.product_images ?? [];
    const primary = images.find((img) => img.is_primary);
    return primary?.image_url ?? images[0]?.image_url ?? null;
  };

  const subtotal = useMemo(
    () => rows.reduce((sum, row) => sum + priceOf(row) * row.quantity, 0),
    [rows, priceOf]
  );

  const hasProblems = rows.some((row) => problemOf(row) != null);

  const handleQuantity = async (row: CartRow, next: number) => {
    // The minimum is on the product's total, so a single row may go down to 1;
    // a total below the minimum is flagged on the row instead.
    if (next < 1) return;

    const maxStock = stockOf(row);
    if (next > maxStock) {
      toast({
        title: t.outOfStock ?? 'Stock limit',
        message: `Only ${maxStock} ${t.units ?? 'units'} available`,
        kind: 'error',
      });
      return;
    }

    setBusyId(row.id);
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, quantity: next } : r)));
    await updateQuantity(row.id, next);
    setBusyId(null);
  };

  const handleRemove = async (row: CartRow) => {
    setBusyId(row.id);
    setRows((prev) => prev.filter((r) => r.id !== row.id));
    await removeItem(row.id);
    await refresh();
    setBusyId(null);
  };

  /* ── Guest: a friendly prompt, never an error ─────────────────────────── */
  if (!userId) {
    return (
      <div className="space-y-5">
        <Header title={t.myCart ?? 'My Cart'} />
        <EmptyState
          icon={<ShoppingBag size={26} />}
          title={t.signInToViewCart ?? 'Sign in to view cart'}
          message={t.loginToAddItems ?? 'Log in to add items and complete your purchase'}
          action={
            <Link
              href="/login?next=/cart"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-secondary px-5 text-xl font-bold text-white transition-colors hover:bg-secondary-dark notranslate"
              translate="no"
            >
              {language.code === 'el' ? 'Σύνδεση' : (t.signIn ?? 'Sign In')}
              <ArrowRight size={16} />
            </Link>
          }
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-5">
        <Header title={t.myCart ?? 'My Cart'} />
        <SkeletonRows rows={3} />
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="space-y-5">
        <Header title={t.myCart ?? 'My Cart'} />
        <EmptyState
          icon={<ShoppingBag size={26} />}
          title={t.yourCartIsEmpty ?? 'Your cart is empty'}
          message={t.startAddingItems ?? 'Start adding items from the shop'}
          action={
            <Link
              href="/shop"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-secondary px-5 text-xl font-bold text-white transition-colors hover:bg-secondary-dark"
            >
              {t.browseShop ?? 'Browse Shop'}
              <ArrowRight size={16} />
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Header title={t.myCart ?? 'My Cart'} count={rows.length} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        {/* Lines */}
        <ul className="flex flex-col gap-3.5">
          <AnimatePresence initial={false}>
            {rows.map((row, index) => {
              const unitPrice = priceOf(row);
              const image = imageOf(row);
              const stock = stockOf(row);
              const problem = problemOf(row);
              const wholesale = termsOf(row)?.isWholesale ?? false;

              // Real variations are named on the row; typed-in colour / size
              // labels only apply to products without them.
              const variants = row.variant_id ? [] : getVariantsForProduct(row.product_id);
              const primaryVariant = variants[0];
              const productUrl = getProductUrlWithVariant(row.product_id, primaryVariant);

              return (
                <motion.li
                  key={row.id}
                  layout
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0, transition: { delay: index * 0.04 } }}
                  exit={{ opacity: 0, x: -24, height: 0, marginBottom: -14 }}
                  transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                  className="flex gap-3.5 overflow-hidden rounded-2xl border border-edge bg-surface p-3.5"
                >
                  <Link
                    href={productUrl}
                    className="relative h-[88px] w-[88px] shrink-0 overflow-hidden rounded-lg bg-surface-page"
                  >
                    {image ? (
                      <SmartImage src={image} alt={row.products?.name ?? ''} sizes="88px" className="object-cover" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-content-tertiary">
                        <ShoppingBag size={22} />
                      </span>
                    )}
                  </Link>

                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Link
                      href={productUrl}
                      className="line-clamp-2 text-md font-bold text-content-primary hover:text-primary"
                    >
                      {row.products?.name ?? 'Product'}
                    </Link>

                    {row.product_variants && (
                      <span
                        className="inline-flex w-fit items-center rounded-lg border border-edge bg-surface-page px-2 py-0.5 text-xs font-bold text-primary notranslate"
                        translate="no"
                      >
                        {row.product_variants.name}
                      </span>
                    )}

                    {/* Selected Colour & Size badges */}
                    {variants.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 py-0.5 notranslate" translate="no">
                        {variants.map((v, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-page px-2 py-0.5 text-xs font-semibold text-content-secondary"
                          >
                            {v.color && (
                              <span className="flex items-center gap-1">
                                <span className="text-content-tertiary">
                                  {language.code === 'el' ? 'Χρώμα:' : 'Colour:'}
                                </span>
                                <span className="font-bold text-primary">{v.color}</span>
                              </span>
                            )}
                            {v.color && v.size && <span className="text-edge">·</span>}
                            {v.size && (
                              <span className="flex items-center gap-1">
                                <span className="text-content-tertiary">
                                  {language.code === 'el' ? 'Μέγεθος:' : 'Size:'}
                                </span>
                                <span className="font-bold text-secondary">{v.size}</span>
                              </span>
                            )}
                            {variants.length > 1 && (
                              <span className="ml-1 rounded-full bg-primary/10 px-1.5 text-3xs font-bold text-primary">
                                &times;{v.quantity}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    <span className="text-2xl font-extrabold text-secondary">
                      {formatPrice(unitPrice)}
                      {wholesale && isB2B && (
                        <span className="ml-2 align-middle text-xs font-bold text-content-tertiary">
                          {t.wholesalePrice ?? 'Wholesale Price'}
                        </span>
                      )}
                    </span>

                    {problem && (
                      <p className="text-sm font-semibold text-warning">{problem}</p>
                    )}

                    <p className="text-sm text-content-tertiary">
                      {t.subtotal ?? 'Subtotal'}:{' '}
                      <span className="font-bold text-content-secondary">
                        {formatPrice(unitPrice * row.quantity)}
                      </span>
                    </p>

                    <div className="mt-1 flex flex-wrap items-center gap-3">
                      <QuantityStepper
                        value={row.quantity}
                        min={1}
                        max={Math.max(stock, 1)}
                        onChange={(next) => void handleQuantity(row, next)}
                      />
                      <span className="text-xs font-bold text-content-tertiary">
                        {(t.available ?? 'of {count} available').replace('{count}', String(stock))}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRemove(row)}
                    disabled={busyId === row.id}
                    aria-label={`Remove ${row.products?.name ?? 'item'}`}
                    className="h-9 w-9 shrink-0 self-start rounded-lg text-error transition-colors hover:bg-error/10 disabled:opacity-40"
                  >
                    <Trash2 size={17} className="mx-auto" />
                  </button>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>

        {/* Summary */}
        <motion.aside
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col gap-2.5 rounded-2xl border border-edge bg-surface p-5 lg:sticky lg:top-6"
        >
          <div className="flex items-center justify-between">
            <span className="text-md text-content-tertiary">
              {(t.subtotalCount ?? 'Subtotal ({count} items)').replace('{count}', String(rows.length))}
            </span>
            <span className="text-md font-bold text-content-primary">{formatPrice(subtotal)}</span>
          </div>

          <div className="flex items-center justify-between border-t border-edge pt-2.5">
            <span className="text-xl font-bold text-content-primary">{t.total ?? 'Total'}</span>
            <span className="text-5xl font-extrabold text-content-primary">{formatPrice(subtotal)}</span>
          </div>

          <p className="text-xs text-content-tertiary">
            {t.shipping ?? 'Shipping'} &amp; {t.vat ?? 'VAT'} calculated at checkout.
          </p>

          {hasProblems && (
            <p className="text-sm font-semibold text-warning">
              Some items need attention before you can check out.
            </p>
          )}

          <Button
            fullWidth
            size="lg"
            className="mt-1.5"
            disabled={hasProblems}
            onClick={() => router.push('/checkout')}
          >
            {t.proceedToCheckout ?? 'Proceed to Checkout'}
            <ArrowRight size={17} />
          </Button>

          <p className="text-center text-2xs font-bold uppercase tracking-[0.5px] text-content-tertiary">
            Shown in {displayCurrency.code}
          </p>
        </motion.aside>
      </div>
    </div>
  );
}

function Header({ title, count }: { title: string; count?: number }) {
  return (
    <div className="flex items-center gap-3">
      <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">{title}</h1>
      {count ? (
        <span className="rounded-lg bg-secondary px-2.5 py-0.5 text-base font-bold text-white">{count}</span>
      ) : null}
    </div>
  );
}
