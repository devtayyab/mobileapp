/**
 * Price and minimum for a product, as the storefront shows them.
 *
 * This mirrors the database function `product_purchase_terms` (see
 * supabase/migrations/20261222000000_product_variants_and_role_guard.sql).
 * The server decides what is actually charged at checkout; this file exists so
 * the product page and the cart can show the same answer while the buyer is
 * still choosing. Keep the two in step.
 *
 * Shared by the website (`@shared/lib/pricing`) and the mobile app
 * (`@/lib/pricing`): no platform imports here.
 */

export type SellingMode = 'retail' | 'wholesale' | 'both';

export type PricedProduct = {
  selling_mode?: SellingMode | string | null;
  b2c_price: number | null;
  b2b_price: number | null;
  /** Wholesale minimum. */
  moq?: number | null;
  /** Retail minimum. */
  b2c_moq?: number | null;
};

export type PricedVariant = {
  id: string;
  name: string;
  options?: Record<string, string> | null;
  sku?: string | null;
  stock_quantity: number;
  b2c_price: number | null;
  b2b_price: number | null;
  /** This variation's own picture, if the supplier gave it one. */
  image_url?: string | null;
  is_active?: boolean | null;
};

export type PriceTier = {
  /** null = a level of the product itself. */
  variant_id: string | null;
  min_quantity: number;
  unit_price: number;
};

export type PurchaseTerms = {
  purchasable: boolean;
  /** Why not, when not purchasable. */
  reason: string | null;
  isWholesale: boolean;
  unitPrice: number | null;
  minQuantity: number;
};

const positive = (n: number | null | undefined): number | null =>
  n != null && Number(n) > 0 ? Number(n) : null;

/** Products saved before the selling option existed have none stored. */
export function sellingModeOf(product: PricedProduct): SellingMode {
  const mode = product.selling_mode;
  if (mode === 'retail' || mode === 'wholesale' || mode === 'both') return mode;
  if (positive(product.b2c_price) == null) return 'wholesale';
  return positive(product.b2b_price) == null ? 'retail' : 'both';
}

function ownLevels(variant: PricedVariant | null | undefined, tiers: PriceTier[]): boolean {
  if (!variant) return false;
  return positive(variant.b2b_price) != null || tiers.some((t) => t.variant_id === variant.id);
}

/**
 * The wholesale price ladder that applies to this product / variation, lowest
 * quantity first. The first step is the wholesale minimum at the base
 * wholesale price.
 */
export function wholesaleLevels(
  product: PricedProduct,
  tiers: PriceTier[],
  variant?: PricedVariant | null
): { minQuantity: number; unitPrice: number }[] {
  const mode = sellingModeOf(product);
  if (mode === 'retail') return [];

  const base = positive(variant?.b2b_price) ?? positive(product.b2b_price);
  if (base == null) return [];

  const moq = Math.max(1, Number(product.moq ?? 1));
  const own = ownLevels(variant, tiers);
  const applicable = tiers
    .filter((t) => (own ? t.variant_id === variant?.id : t.variant_id == null))
    .filter((t) => t.min_quantity > moq)
    .sort((a, b) => a.min_quantity - b.min_quantity);

  // A level at or below the minimum replaces the base price from the start.
  const atStart = tiers
    .filter((t) => (own ? t.variant_id === variant?.id : t.variant_id == null))
    .filter((t) => t.min_quantity <= moq)
    .sort((a, b) => b.min_quantity - a.min_quantity)[0];

  return [
    { minQuantity: moq, unitPrice: atStart ? Number(atStart.unit_price) : base },
    ...applicable.map((t) => ({ minQuantity: t.min_quantity, unitPrice: Number(t.unit_price) })),
  ];
}

/**
 * @param totalQuantity the quantity of this PRODUCT in the order, across all
 *   of its variations: minimums and price levels are counted on that total.
 */
export function purchaseTerms(
  product: PricedProduct,
  tiers: PriceTier[],
  isBusiness: boolean,
  totalQuantity: number,
  variant?: PricedVariant | null
): PurchaseTerms {
  const mode = sellingModeOf(product);
  const qty = Math.max(1, Math.floor(totalQuantity || 1));
  const retailPrice = positive(variant?.b2c_price) ?? positive(product.b2c_price);
  const wholesalePrice = positive(variant?.b2b_price) ?? positive(product.b2b_price);
  const moq = Math.max(1, Number(product.moq ?? 1));
  const retailMin = Math.max(1, Number(product.b2c_moq ?? 1));

  const wholesaleOk = mode !== 'retail' && wholesalePrice != null && isBusiness;
  const retailOk = mode !== 'wholesale' && retailPrice != null;

  if (wholesaleOk && (qty >= moq || !retailOk)) {
    const levels = wholesaleLevels(product, tiers, variant);
    let unitPrice = wholesalePrice as number;
    for (const level of levels) {
      if (level.minQuantity <= qty) unitPrice = level.unitPrice;
    }
    return { purchasable: true, reason: null, isWholesale: true, unitPrice, minQuantity: moq };
  }

  if (retailOk) {
    return {
      purchasable: true,
      reason: null,
      isWholesale: false,
      unitPrice: retailPrice,
      minQuantity: retailMin,
    };
  }

  return {
    purchasable: false,
    reason: 'This product is sold wholesale only and needs a business account',
    isWholesale: true,
    unitPrice: null,
    minQuantity: moq,
  };
}

/** The price to print on a card or as a "from" price before a quantity is chosen. */
export function displayPrice(product: PricedProduct, isBusiness: boolean): number | null {
  const mode = sellingModeOf(product);
  const retail = positive(product.b2c_price);
  const wholesale = positive(product.b2b_price);
  if (isBusiness && mode !== 'retail' && wholesale != null) return wholesale;
  if (mode !== 'wholesale' && retail != null) return retail;
  return null;
}

export type OptionLabels = { color: string; size: string };

/**
 * What the supplier calls the two option groups of a product. They default to
 * "Colour" and "Size" but may be anything, e.g. "Pattern" and "Capacity".
 * Stored in products.specifications.option_labels.
 */
export function optionLabelsOf(specifications: unknown): OptionLabels {
  const raw = (specifications as { option_labels?: { color?: unknown; size?: unknown } } | null)
    ?.option_labels;
  const clean = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 30) : fallback;
  return { color: clean(raw?.color, 'Colour'), size: clean(raw?.size, 'Size') };
}

/**
 * The picture to show on the button of one value of the first option group:
 * the variation with the chosen second option if it has one, otherwise any
 * variation of that value that has a picture.
 */
export function variantImageFor<V extends PricedVariant>(
  variants: V[],
  color?: string | null,
  size?: string | null
): string | null {
  const exact = findVariant(variants, color, size)?.image_url;
  if (exact) return exact;
  const wanted = (color ?? '').trim().toLowerCase();
  if (!wanted) return null;
  const sibling = variants.find(
    (v) =>
      v.is_active !== false &&
      !!v.image_url &&
      (v.options?.Colour ?? '').trim().toLowerCase() === wanted
  );
  return sibling?.image_url ?? null;
}

/** "Red / M" from the chosen colour and size; the name a variation is stored under. */
export function variantNameFor(color?: string | null, size?: string | null): string {
  return [color, size].map((part) => (part ?? '').trim()).filter(Boolean).join(' / ');
}

/** The variation matching the chosen colour and size, if the product has variations. */
export function findVariant<V extends PricedVariant>(
  variants: V[],
  color?: string | null,
  size?: string | null
): V | null {
  const wanted = variantNameFor(color, size).toLowerCase();
  if (!wanted) return null;
  return (
    variants.find((v) => v.is_active !== false && v.name.trim().toLowerCase() === wanted) ?? null
  );
}
