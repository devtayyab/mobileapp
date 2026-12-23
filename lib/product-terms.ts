/**
 * Saving and loading a product's wholesale price levels and variations.
 *
 * Shared by the supplier product form on the website and in the mobile app so
 * both write the same rows. No platform imports here.
 *
 * Tables: product_price_tiers, product_variants
 * (supabase/migrations/20261221… and 20261222…).
 */
import { variantNameFor, type PriceTier, type PricedVariant } from './pricing';

/** One wholesale price level as typed into the form. */
export type TierDraft = { min_quantity: string; unit_price: string };

/** One variation as typed into the form. Blank prices = use the product's. */
export type VariantDraft = {
  /** Present once saved. */
  id?: string;
  color: string;
  size: string;
  sku: string;
  stock_quantity: string;
  b2c_price: string;
  b2b_price: string;
  /** Public URL of this variation's picture; '' = none. */
  image_url: string;
  /** This variation's own wholesale price levels; empty = use the product's. */
  tiers: TierDraft[];
};

export type ProductTerms = {
  tiers: PriceTier[];
  variants: PricedVariant[];
};

type Client = { from: (table: string) => any };

const num = (value: string): number | null => {
  const n = Number(String(value ?? '').trim());
  return String(value ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

export function draftName(draft: Pick<VariantDraft, 'color' | 'size'>): string {
  return variantNameFor(draft.color, draft.size);
}

/** Every colour x size combination, keeping what the supplier already typed. */
export function buildVariantDrafts(
  colors: string[],
  sizes: string[],
  existing: VariantDraft[]
): VariantDraft[] {
  const byName = new Map(existing.map((d) => [draftName(d).toLowerCase(), d]));
  const colorList = colors.length > 0 ? colors : [''];
  const sizeList = sizes.length > 0 ? sizes : [''];
  const result: VariantDraft[] = [];

  for (const color of colorList) {
    for (const size of sizeList) {
      const name = variantNameFor(color, size);
      if (!name) continue;
      result.push(
        byName.get(name.toLowerCase()) ?? {
          color,
          size,
          sku: '',
          stock_quantity: '0',
          b2c_price: '',
          b2b_price: '',
          image_url: '',
          tiers: [],
        }
      );
    }
  }
  return result;
}

/** Returns a message for the first problem found, or null when all is well. */
export function validateTerms(input: {
  sellingMode: 'retail' | 'wholesale' | 'both';
  b2cPrice: string;
  b2bPrice: string;
  moq: string;
  tiers: TierDraft[];
  variants: VariantDraft[];
}): string | null {
  const retail = input.sellingMode !== 'wholesale';
  const wholesale = input.sellingMode !== 'retail';

  if (retail && !((num(input.b2cPrice) ?? 0) > 0)) return 'Enter the retail price.';
  if (wholesale && !((num(input.b2bPrice) ?? 0) > 0)) return 'Enter the wholesale price.';

  const moq = Math.max(1, Math.floor(num(input.moq) ?? 1));

  const checkTiers = (tiers: TierDraft[], label: string, basePrice: number | null): string | null => {
    const seen = new Set<number>();
    for (const tier of tiers) {
      const qty = num(tier.min_quantity);
      const price = num(tier.unit_price);
      if (qty == null && price == null) continue;
      if (qty == null || qty < 1 || !Number.isInteger(qty)) {
        return `${label}: each price level needs a whole quantity.`;
      }
      if (price == null || price <= 0) return `${label}: each price level needs a price.`;
      if (qty <= moq) {
        return `${label}: a price level must start above the wholesale minimum (${moq}).`;
      }
      if (seen.has(qty)) return `${label}: the quantity ${qty} appears twice.`;
      if (basePrice != null && price >= basePrice) {
        return `${label}: the price from ${qty} units should be lower than the wholesale price.`;
      }
      seen.add(qty);
    }
    return null;
  };

  if (wholesale) {
    const problem = checkTiers(input.tiers, 'Wholesale price levels', num(input.b2bPrice));
    if (problem) return problem;
  }

  const names = new Set<string>();
  for (const variant of input.variants) {
    const name = draftName(variant);
    if (!name) return 'Every variation needs a name.';
    if (names.has(name.toLowerCase())) return `The variation "${name}" appears twice.`;
    names.add(name.toLowerCase());

    const stock = num(variant.stock_quantity);
    if (stock == null || stock < 0 || !Number.isInteger(stock)) {
      return `${name}: enter the stock as a whole number.`;
    }
    const vRetail = num(variant.b2c_price);
    const vWholesale = num(variant.b2b_price);
    if (vRetail != null && vRetail <= 0) return `${name}: the retail price must be above zero.`;
    if (vWholesale != null && vWholesale <= 0) return `${name}: the wholesale price must be above zero.`;

    if (wholesale) {
      const problem = checkTiers(variant.tiers, name, vWholesale ?? num(input.b2bPrice));
      if (problem) return problem;
    }
  }

  return null;
}

/**
 * Writes the price levels and variations of one product.
 * Variations no longer in the list are switched off, not deleted, so past
 * orders keep pointing at them.
 */
export async function saveProductTerms(
  supabase: Client,
  productId: string,
  input: {
    sellingMode: 'retail' | 'wholesale' | 'both';
    tiers: TierDraft[];
    variants: VariantDraft[];
  }
): Promise<void> {
  const retail = input.sellingMode !== 'wholesale';
  const wholesale = input.sellingMode !== 'retail';

  // 1. Variations
  const rows = input.variants.map((variant, index) => ({
    product_id: productId,
    name: draftName(variant),
    options: {
      ...(variant.color.trim() ? { Colour: variant.color.trim() } : {}),
      ...(variant.size.trim() ? { Size: variant.size.trim() } : {}),
    },
    sku: variant.sku.trim() || null,
    stock_quantity: Math.max(0, Math.floor(num(variant.stock_quantity) ?? 0)),
    b2c_price: retail ? num(variant.b2c_price) : null,
    b2b_price: wholesale ? num(variant.b2b_price) : null,
    image_url: (variant.image_url ?? '').trim() || null,
    is_active: true,
    display_order: index,
  }));

  const idByName = new Map<string, string>();

  if (rows.length > 0) {
    const { data, error } = await supabase
      .from('product_variants')
      .upsert(rows, { onConflict: 'product_id,name' })
      .select('id, name');
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as { id: string; name: string }[]) {
      idByName.set(row.name.toLowerCase(), row.id);
    }
  }

  const keep = Array.from(idByName.values());
  let retire = supabase
    .from('product_variants')
    .update({ is_active: false })
    .eq('product_id', productId)
    .eq('is_active', true);
  if (keep.length > 0) retire = retire.not('id', 'in', `(${keep.join(',')})`);
  const { error: retireError } = await retire;
  if (retireError) throw new Error(retireError.message);

  // 2. Price levels: replaced as a whole.
  const { error: clearError } = await supabase
    .from('product_price_tiers')
    .delete()
    .eq('product_id', productId);
  if (clearError) throw new Error(clearError.message);

  if (!wholesale) return;

  const tierRows: { product_id: string; variant_id: string | null; min_quantity: number; unit_price: number }[] = [];
  const push = (tiers: TierDraft[], variantId: string | null) => {
    for (const tier of tiers) {
      const qty = num(tier.min_quantity);
      const price = num(tier.unit_price);
      if (qty == null || price == null) continue;
      tierRows.push({ product_id: productId, variant_id: variantId, min_quantity: qty, unit_price: price });
    }
  };

  push(input.tiers, null);
  for (const variant of input.variants) {
    const id = idByName.get(draftName(variant).toLowerCase());
    if (id) push(variant.tiers, id);
  }

  if (tierRows.length > 0) {
    const { error } = await supabase.from('product_price_tiers').insert(tierRows);
    if (error) throw new Error(error.message);
  }
}

/** Price levels and active variations of one product, for the form or the product page. */
export async function loadProductTerms(supabase: Client, productId: string): Promise<ProductTerms> {
  const [tiersRes, variantsRes] = await Promise.all([
    supabase
      .from('product_price_tiers')
      .select('variant_id, min_quantity, unit_price')
      .eq('product_id', productId)
      .order('min_quantity', { ascending: true }),
    supabase
      .from('product_variants')
      .select('id, name, options, sku, stock_quantity, b2c_price, b2b_price, image_url, is_active')
      .eq('product_id', productId)
      .eq('is_active', true)
      .order('display_order', { ascending: true }),
  ]);

  return {
    tiers: ((tiersRes.data ?? []) as PriceTier[]).map((t) => ({
      variant_id: t.variant_id,
      min_quantity: Number(t.min_quantity),
      unit_price: Number(t.unit_price),
    })),
    variants: ((variantsRes.data ?? []) as PricedVariant[]).map((v) => ({
      ...v,
      stock_quantity: Number(v.stock_quantity ?? 0),
      b2c_price: v.b2c_price == null ? null : Number(v.b2c_price),
      b2b_price: v.b2b_price == null ? null : Number(v.b2b_price),
    })),
  };
}

/** Turns saved rows back into what the form edits. */
export function termsToDrafts(terms: ProductTerms): { tiers: TierDraft[]; variants: VariantDraft[] } {
  const toDraft = (t: PriceTier): TierDraft => ({
    min_quantity: String(t.min_quantity),
    unit_price: String(t.unit_price),
  });

  return {
    tiers: terms.tiers.filter((t) => t.variant_id == null).map(toDraft),
    variants: terms.variants.map((v) => ({
      id: v.id,
      color: v.options?.Colour ?? (v.options?.Size ? '' : v.name),
      size: v.options?.Size ?? '',
      sku: v.sku ?? '',
      stock_quantity: String(v.stock_quantity ?? 0),
      b2c_price: v.b2c_price == null ? '' : String(v.b2c_price),
      b2b_price: v.b2b_price == null ? '' : String(v.b2b_price),
      image_url: v.image_url ?? '',
      tiers: terms.tiers.filter((t) => t.variant_id === v.id).map(toDraft),
    })),
  };
}
