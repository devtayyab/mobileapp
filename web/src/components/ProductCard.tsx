'use client';

import Link from 'next/link';
import { motion } from 'framer-motion';
import { ShoppingCart, Star } from 'lucide-react';
import { useCurrency } from '@/providers/CurrencyProvider';
import { useCart } from '@/providers/CartProvider';
import { cn } from '@/lib/cn';
import { SmartImage } from '@/components/ui/SmartImage';

export type ProductCardData = {
  id: string;
  name: string;
  /** null on a wholesale-only product. */
  b2c_price: number | null;
  b2b_price: number | null;
  stock_quantity: number;
  /** Sold per variation: the buyer has to choose one on the product page. */
  hasVariants?: boolean;
  is_featured?: boolean;
  categoryName?: string | null;
  imageUrl?: string | null;
  /** Wholesale (B2B) minimum order quantity. */
  moq?: number | null;
  /** Retail (B2C) minimum order quantity. */
  b2cMoq?: number | null;
  /** Below this, the tile shows an "only N left" warning (mobile parity). */
  lowStockThreshold?: number | null;
};

/**
 * Mobile recipe: radius 16 card, square image, category micro-label,
 * 2-line name, bold price in Colors.secondary.
 */
export function ProductCard({
  product,
  isB2B,
  canAddToCart = true,
  priority = false,
  className,
}: {
  product: ProductCardData;
  isB2B: boolean;
  canAddToCart?: boolean;
  /** First row of a page: load the photo immediately instead of lazily. */
  priority?: boolean;
  className?: string;
}) {
  const { formatPrice } = useCurrency();
  const { addItem } = useCart();

  // Wholesale-only products are only ever listed to business accounts (and to
  // their own supplier), so falling back to the wholesale price is safe.
  const price =
    (isB2B && product.b2b_price ? product.b2b_price : product.b2c_price) ?? product.b2b_price ?? 0;
  // Only business accounts may put a wholesale-only product in the cart.
  const purchasable = product.b2c_price != null || isB2B;
  const outOfStock = product.stock_quantity <= 0;
  // The minimum that applies to this buyer, shown as a badge when above 1.
  const minOrder = Math.max(1, (isB2B ? product.moq : product.b2cMoq) ?? 1);
  const showMoq = minOrder > 1;
  const lowStock =
    !outOfStock &&
    product.lowStockThreshold != null &&
    product.stock_quantity <= product.lowStockThreshold;

  return (
    <div
      className={cn(
        'group overflow-hidden rounded-2xl border border-edge bg-surface transition-all duration-200 hover:-translate-y-1 hover:shadow-card',
        className
      )}
    >
      <Link href={`/product/${product.id}`} prefetch={false} className="block">
        <div className="relative aspect-square overflow-hidden bg-surface-page">
          {product.imageUrl ? (
            <SmartImage
              src={product.imageUrl}
              alt={product.name}
              priority={priority}
              sizes="(min-width: 1280px) 240px, (min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
              className="object-cover transition-transform duration-300 group-hover:scale-105"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-content-tertiary">
              <ShoppingCart size={28} />
            </div>
          )}

          {product.is_featured && (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-3xl bg-warning px-2 py-1 text-2xs font-extrabold uppercase tracking-[0.5px] text-white">
              <Star size={9} /> Featured
            </span>
          )}
          {outOfStock && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45">
              <span className="rounded-3xl bg-surface px-3 py-1 text-xs font-extrabold uppercase tracking-[0.5px] text-content-primary">
                Out of stock
              </span>
            </div>
          )}
        </div>
      </Link>

      <div className="p-3">
        {product.categoryName && (
          <p className="mb-1 truncate text-2xs font-bold uppercase tracking-[0.4px] text-content-tertiary">
            {product.categoryName}
          </p>
        )}

        <Link href={`/product/${product.id}`} prefetch={false}>
          <h3 className="mb-1.5 line-clamp-2 min-h-[2.4em] text-sm font-semibold text-content-primary hover:text-primary">
            {product.name}
          </h3>
        </Link>

        {/* MOQ + low-stock hints, matching the mobile shop tile */}
        {(showMoq || lowStock) && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            {showMoq && (
              <span className="rounded-md bg-surface-tint px-1.5 py-0.5 text-2xs font-bold uppercase tracking-[0.4px] text-primary">
                Min {minOrder}
              </span>
            )}
            {lowStock && (
              <span className="rounded-md px-1.5 py-0.5 text-2xs font-bold uppercase tracking-[0.4px] text-warning">
                Only {product.stock_quantity} left
              </span>
            )}
          </div>
        )}

        <div className="flex items-end justify-between gap-2">
          {/* One price only: wholesale for B2B buyers, retail for everyone else. */}
          <p className="text-lg font-extrabold text-secondary">{formatPrice(price)}</p>

          {canAddToCart && !outOfStock && purchasable && !product.hasVariants && (
            <motion.button
              whileTap={{ scale: 0.9 }}
              onClick={() => void addItem(product.id, price, minOrder)}
              aria-label={`Add ${product.name} to cart`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-white transition-colors hover:bg-primary-dark"
            >
              <ShoppingCart size={15} />
            </motion.button>
          )}
        </div>
      </div>
    </div>
  );
}
