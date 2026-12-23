'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { Info, ShoppingCart, Tag, Truck } from 'lucide-react';
import { Button, QuantityStepper } from '@/components/ui';
import { useCart } from '@/providers/CartProvider';
import { useCurrency } from '@/providers/CurrencyProvider';
import { useLanguage } from '@/providers/LanguageProvider';
import { useToast } from '@/providers/ToastProvider';
import { SmartImage } from '@/components/ui/SmartImage';
import { VARIANT_IMAGE_EVENT } from '@/components/product/ProductGallery';
import {
  findVariant,
  optionLabelsOf,
  variantImageFor,
  purchaseTerms,
  sellingModeOf,
  wholesaleLevels,
  type PricedProduct,
  type PricedVariant,
  type PriceTier,
} from '@shared/lib/pricing';

/**
 * Variation choice, quantity, live price and add-to-cart.
 *
 * The price shown follows the same rules the server applies at checkout
 * (`@shared/lib/pricing` mirrors `product_purchase_terms`):
 *  - wholesale prices are for business accounts only
 *  - the wholesale minimum and the price levels are counted on the total
 *    quantity of this product, across all its variations, including what is
 *    already in the cart
 */
export function ProductPurchasePanel({
  productId,
  product,
  tiers,
  variants,
  isB2B,
  stockQuantity,
  shippingCost,
  specifications,
  isSignedIn,
}: {
  productId: string;
  product: PricedProduct;
  /** Wholesale price levels of the product and of its variations. */
  tiers: PriceTier[];
  /** Active variations; empty when the product is sold as one item. */
  variants: PricedVariant[];
  isB2B: boolean;
  stockQuantity: number;
  shippingCost: number | null;
  specifications?: any;
  isSignedIn: boolean;
}) {
  const { t } = useLanguage();
  const { formatPrice } = useCurrency();
  const { addItem, lines } = useCart();
  const { toast } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();

  const colors: string[] = Array.isArray(specifications?.colors) ? specifications.colors : [];
  const sizes: string[] = Array.isArray(specifications?.sizes) ? specifications.sizes : [];
  // The supplier's own names for the two option groups ("Colour" / "Size" by default).
  const labels = optionLabelsOf(specifications);
  const customLabels = Boolean(specifications?.option_labels);

  const paramColor = searchParams.get('color');
  const paramSize = searchParams.get('size');

  const [selectedColor, setSelectedColor] = useState<string>(() => {
    if (paramColor && colors.includes(paramColor)) return paramColor;
    return colors[0] ?? '';
  });
  const [selectedSize, setSelectedSize] = useState<string>(() => {
    if (paramSize && sizes.includes(paramSize)) return paramSize;
    return sizes[0] ?? '';
  });

  useEffect(() => {
    if (paramColor && colors.includes(paramColor)) {
      setSelectedColor(paramColor);
    }
  }, [paramColor, colors]);

  useEffect(() => {
    if (paramSize && sizes.includes(paramSize)) {
      setSelectedSize(paramSize);
    }
  }, [paramSize, sizes]);

  const handleColorChange = (c: string) => {
    setSelectedColor(c);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('color', c);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  };

  const handleSizeChange = (s: string) => {
    setSelectedSize(s);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('size', s);
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  };

  /* ── Variation ──────────────────────────────────────────────────────── */
  const hasVariants = variants.length > 0;
  const variant = hasVariants ? findVariant(variants, selectedColor, selectedSize) : null;
  const missingVariant = hasVariants && !variant;
  const stock = hasVariants ? Math.max(0, variant?.stock_quantity ?? 0) : stockQuantity;
  const outOfStock = stock <= 0;

  /** Whether a colour / size still has any variation in stock, to dim the rest. */
  const optionAvailable = (color: string, size: string) =>
    !hasVariants || (findVariant(variants, color, size)?.stock_quantity ?? 0) > 0;

  // Picking a variation with its own picture shows that picture in the gallery.
  const variantImage = hasVariants ? variantImageFor(variants, selectedColor, selectedSize) : null;
  useEffect(() => {
    if (variantImage && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(VARIANT_IMAGE_EVENT, { detail: variantImage }));
    }
  }, [variantImage]);

  const showImages = hasVariants && colors.some((c) => variantImageFor(variants, c, selectedSize));

  /* ── Quantity already in the cart counts towards minimums and levels ── */
  const inCart = useMemo(
    () => lines.filter((l) => l.product_id === productId).reduce((sum, l) => sum + l.quantity, 0),
    [lines, productId]
  );
  const variantInCart = useMemo(
    () =>
      lines
        .filter((l) => l.product_id === productId && (l.variant_id ?? null) === (variant?.id ?? null))
        .reduce((sum, l) => sum + l.quantity, 0),
    [lines, productId, variant]
  );

  // The smallest order this buyer may place (wholesale minimum only when
  // retail is not open to them).
  const hardMinimum = purchaseTerms(product, tiers, isB2B, 1, variant).minQuantity;
  const remainingStock = Math.max(0, stock - variantInCart);
  const minQuantity = Math.max(1, Math.min(hardMinimum - inCart, Math.max(remainingStock, 1)));

  const [quantity, setQuantity] = useState(minQuantity);
  const [adding, setAdding] = useState(false);

  const clamp = (next: number) =>
    Math.min(Math.max(next, minQuantity), Math.max(remainingStock, minQuantity));

  // Switching variation can change both the minimum and the stock.
  useEffect(() => {
    setQuantity((current) => Math.min(Math.max(current, minQuantity), Math.max(remainingStock, minQuantity)));
  }, [minQuantity, remainingStock]);

  const terms = purchaseTerms(product, tiers, isB2B, inCart + quantity, variant);
  const unitPrice = terms.unitPrice ?? 0;
  const levels = isB2B ? wholesaleLevels(product, tiers, variant) : [];
  const wholesaleMinimum = levels[0]?.minQuantity ?? 1;
  const mode = sellingModeOf(product);
  const currentLevel = terms.isWholesale
    ? [...levels].reverse().find((level) => level.minQuantity <= inCart + quantity)
    : undefined;

  // The minimum that applies to this buyer, told next to each variation.
  const showsWholesale = isB2B && mode !== 'retail';
  const minimumLine = showsWholesale
    ? `Wholesale minimum: ${Math.max(1, Number(product.moq ?? 1))} units`
    : hardMinimum > 1
      ? `Minimum order: ${hardMinimum} units`
      : null;

  /** Stock and minimum of one option, shown on hover and under the buttons. */
  const optionInfo = (color: string, size: string): string | null => {
    if (!hasVariants) return null;
    const found = findVariant(variants, color, size);
    if (!found) return 'Not available';
    const stockLine = found.stock_quantity > 0 ? `${found.stock_quantity} in stock` : 'Out of stock';
    return minimumLine ? `${stockLine} · ${minimumLine}` : stockLine;
  };

  const blocked = !terms.purchasable || missingVariant || outOfStock || remainingStock <= 0;

  const handleAddToCart = async () => {
    setAdding(true);
    try {
      await addItem(
        productId,
        unitPrice,
        quantity,
        { color: selectedColor || undefined, size: selectedSize || undefined },
        variant?.id ?? null
      );
      router.push('/cart');
    } catch {
      toast({
        title: 'Could not add to cart',
        message: 'Please try again.',
        kind: 'error',
      });
    } finally {
      setAdding(false);
    }
  };

  const optionButton = (active: boolean, available: boolean, extra = '') =>
    `rounded-xl px-3 py-1.5 text-sm font-bold transition-all notranslate ${extra} ${
      active
        ? 'border-2 border-secondary bg-surface text-secondary shadow-sm ring-1 ring-secondary/20'
        : 'border border-edge bg-surface text-content-secondary hover:border-content-tertiary'
    } ${available ? '' : 'opacity-45 line-through'}`;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.05, ease: 'easeOut' }}
      className="space-y-4 rounded-2xl border border-edge bg-surface p-4"
    >
      {/* Colour selection if available */}
      {colors.length > 0 && (
        <div className="space-y-2 border-b border-edge-light pb-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-content-primary">
              {customLabels ? labels.color : (t.colour ?? t.color ?? 'Colour')}:
            </span>
            <span className="text-sm font-semibold text-secondary notranslate" translate="no">
              {selectedColor}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {colors.map((c) => {
              const info = optionInfo(c, selectedSize);
              const image = showImages ? variantImageFor(variants, c, selectedSize) : null;
              const active = selectedColor === c;
              const available = optionAvailable(c, selectedSize);
              return (
                <span key={c} className="group relative">
                  <button
                    type="button"
                    onClick={() => handleColorChange(c)}
                    title={info ? `${c} — ${info}` : c}
                    aria-pressed={active}
                    className={
                      showImages
                        ? `flex w-[76px] flex-col items-center gap-1 rounded-xl p-1 text-xs font-bold transition-all notranslate ${
                            active
                              ? 'border-2 border-secondary bg-surface text-secondary shadow-sm ring-1 ring-secondary/20'
                              : 'border border-edge bg-surface text-content-secondary hover:border-content-tertiary'
                          } ${available ? '' : 'opacity-45'}`
                        : optionButton(active, available)
                    }
                    translate="no"
                  >
                    {showImages && (
                      <span className="relative block h-16 w-16 overflow-hidden rounded-lg bg-surface-tint">
                        {image && (
                          <SmartImage src={image} alt={c} sizes="64px" className="object-cover" />
                        )}
                      </span>
                    )}
                    <span className={showImages ? 'line-clamp-2 w-full break-words text-center leading-tight' : ''}>
                      {c}
                    </span>
                  </button>
                  {info && (
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden w-max max-w-[220px] -translate-x-1/2 rounded-lg bg-content-primary px-2.5 py-1.5 text-center text-xs font-semibold text-surface shadow-md group-hover:block group-focus-within:block"
                    >
                      {info}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Size selection if available */}
      {sizes.length > 0 && (
        <div className="space-y-2 border-b border-edge-light pb-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-content-primary">
              {customLabels ? labels.size : (t.size ?? 'Size')}:
            </span>
            <span className="text-sm font-semibold text-secondary notranslate" translate="no">
              {selectedSize}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {sizes.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => handleSizeChange(s)}
                title={optionInfo(selectedColor, s) ? `${s} — ${optionInfo(selectedColor, s)}` : s}
                className={optionButton(
                  selectedSize === s,
                  optionAvailable(selectedColor, s),
                  'min-w-[40px] text-center'
                )}
                translate="no"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {variant && (
        <p className="text-sm text-content-tertiary">
          <span className="font-bold text-content-secondary notranslate" translate="no">
            {variant.name}
          </span>
          {variant.sku ? ` · SKU: ${variant.sku}` : ''}
          {` · ${optionInfo(selectedColor, selectedSize)}`}
        </p>
      )}

      {missingVariant && (
        <Notice tone="warning">This combination is not available. Please choose another one.</Notice>
      )}

      {!terms.purchasable && (
        <Notice tone="warning">
          {terms.reason}.{' '}
          <Link href="/wholesale" className="underline">
            Open a business account
          </Link>
        </Notice>
      )}

      {/* Wholesale price levels, for business accounts */}
      {levels.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-edge">
          <div className="flex items-center gap-1.5 bg-surface-tint px-3 py-2 text-sm font-bold text-secondary">
            <Tag size={13} />
            {t.wholesalePrice ?? 'Wholesale Price'}
          </div>
          <table className="w-full text-sm">
            <tbody>
              {levels.map((level, index) => {
                const next = levels[index + 1];
                const active = currentLevel?.minQuantity === level.minQuantity;
                return (
                  <tr
                    key={level.minQuantity}
                    className={active ? 'bg-secondary/10 font-bold text-secondary' : 'text-content-secondary'}
                  >
                    <td className="px-3 py-1.5">
                      {next
                        ? `${level.minQuantity} – ${next.minQuantity - 1} units`
                        : `${level.minQuantity}+ units`}
                    </td>
                    <td className="px-3 py-1.5 text-right">{formatPrice(level.unitPrice)} / unit</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {hasVariants && (
            <p className="border-t border-edge-light px-3 py-1.5 text-xs text-content-tertiary">
              Quantities of all variations of this product are counted together.
            </p>
          )}
        </div>
      )}

      {/* Business buyer below the wholesale minimum on a product also sold at retail */}
      {isB2B && mode === 'both' && terms.purchasable && !terms.isWholesale && levels.length > 0 && (
        <Notice tone="info">
          {`Retail price applies below ${wholesaleMinimum} units. Add ${Math.max(
            1,
            wholesaleMinimum - inCart - quantity
          )} more for the wholesale price.`}
        </Notice>
      )}

      <h2 className="text-xl font-bold text-content-primary">{t.quantity ?? 'Quantity'}</h2>

      {hardMinimum > 1 && (
        <div className="flex items-center gap-1.5 rounded border border-edge bg-surface-tint p-2.5">
          <Tag size={13} className="shrink-0 text-secondary" />
          <p className="text-sm font-semibold text-secondary">
            {(t.minOrderQuantity ?? 'Minimum order quantity: {count} units').replace(
              '{count}',
              String(hardMinimum)
            )}
          </p>
        </div>
      )}

      {inCart > 0 && (
        <p className="text-sm text-content-tertiary">
          {`${inCart} of this product already in your cart — counted towards the price.`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <QuantityStepper
          value={quantity}
          onChange={(next) => setQuantity(clamp(next))}
          min={minQuantity}
          max={Math.max(remainingStock, minQuantity)}
        />
        <p className="text-sm text-content-tertiary">
          {(t.available ?? 'of {count} available').replace('{count}', String(stock))}
        </p>
      </div>

      {shippingCost != null && shippingCost > 0 && (
        <p className="flex items-center gap-1.5 text-sm text-content-tertiary">
          <Truck size={13} />
          {`+ ${formatPrice(shippingCost)} shipping`}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-edge-light pt-3">
        <div>
          <p className="text-sm text-content-tertiary">{t.total ?? 'Total'}</p>
          <p className="text-4xl font-extrabold text-content-primary">
            {terms.purchasable ? formatPrice(unitPrice * quantity) : '—'}
          </p>
          {terms.purchasable && (
            <p className="text-xs text-content-tertiary">
              {`${formatPrice(unitPrice)} / unit`}
              {terms.isWholesale ? ` · ${t.wholesalePrice ?? 'Wholesale Price'}` : ''}
            </p>
          )}
        </div>

        {!isSignedIn ? (
          <Link href="/login" className="min-w-[200px] flex-1">
            <Button fullWidth size="lg">
              <ShoppingCart size={18} />
              Sign in to add to cart
            </Button>
          </Link>
        ) : (
          <Button
            size="lg"
            className="min-w-[200px] flex-1"
            loading={adding}
            disabled={blocked}
            onClick={() => void handleAddToCart()}
          >
            {!adding && <ShoppingCart size={18} />}
            {outOfStock || remainingStock <= 0
              ? (t.outOfStock ?? 'Out of Stock')
              : (t.addToCart ?? 'Add to Cart')}
          </Button>
        )}
      </div>
    </motion.section>
  );
}

function Notice({ tone, children }: { tone: 'info' | 'warning'; children: React.ReactNode }) {
  return (
    <div
      className={`flex items-start gap-1.5 rounded border p-2.5 text-sm font-semibold ${
        tone === 'warning'
          ? 'border-warning/40 bg-warning/10 text-warning'
          : 'border-edge bg-surface-tint text-secondary'
      }`}
    >
      <Info size={14} className="mt-0.5 shrink-0" />
      <p>{children}</p>
    </div>
  );
}
