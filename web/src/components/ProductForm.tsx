'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { getOrCreateSupplierId } from '@/lib/supabase/supplier';
import type { Category, Product } from '@/types/database';
import { Button, Input, Modal, Select, Textarea } from '@/components/ui';
import { Plus, X, Palette, Ruler, Trash2, Upload } from 'lucide-react';
import { cn } from '@/lib/cn';
import { compressImage } from '@/lib/compress-image';
import { optionLabelsOf, sellingModeOf, type SellingMode } from '@shared/lib/pricing';
import {
  buildVariantDrafts,
  draftName,
  saveProductTerms,
  termsToDrafts,
  validateTerms,
  type ProductTerms,
  type TierDraft,
  type VariantDraft,
} from '@shared/lib/product-terms';

const SELLING_OPTIONS: { value: SellingMode; title: string; hint: string }[] = [
  { value: 'retail', title: 'Retail only', hint: 'Sold to everyone at the retail price.' },
  { value: 'wholesale', title: 'Wholesale only', hint: 'Sold in bulk to business accounts only.' },
  { value: 'both', title: 'Retail & wholesale', hint: 'Both, from the same stock.' },
];

const PRESET_COLORS = [
  { name: 'Black', hex: '#000000' },
  { name: 'White', hex: '#FFFFFF', border: true },
  { name: 'Red', hex: '#EF4444' },
  { name: 'Blue', hex: '#3B82F6' },
  { name: 'Navy', hex: '#1E3A8A' },
  { name: 'Green', hex: '#10B981' },
  { name: 'Yellow', hex: '#F59E0B' },
  { name: 'Gray', hex: '#6B7280' },
  { name: 'Pink', hex: '#EC4899' },
  { name: 'Purple', hex: '#8B5CF6' },
  { name: 'Beige', hex: '#D4B996' },
  { name: 'Brown', hex: '#78350F' },
  { name: 'Orange', hex: '#F97316' },
];

const PRESET_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'];
const PRESET_SHOE_SIZES = ['38', '39', '40', '41', '42', '43', '44', '45'];

type FormValues = {
  name: string;
  description: string;
  category_id: string;
  b2c_price: string;
  b2b_price: string;
  b2c_moq: string;
  moq: string;
  shipping_cost: string;
  stock_quantity: string;
  sku: string;
};

function slugify(name: string) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export type GalleryImage = {
  id?: string;
  url: string;
  file?: File;
  is_primary: boolean;
};

export default function ProductForm({
  categories,
  userId,
  supplierId,
  businessNameFallback,
  existingProduct,
  existingImageUrl,
  existingImages = [],
  existingTerms,
}: {
  categories: Pick<Category, 'id' | 'name'>[];
  userId: string;
  /** Caller's own supplier row; required to scope an edit. */
  supplierId?: string;
  businessNameFallback: string;
  existingProduct?: Pick<
    Product,
    | 'id'
    | 'name'
    | 'description'
    | 'category_id'
    | 'b2c_price'
    | 'b2b_price'
    | 'b2c_moq'
    | 'moq'
    | 'shipping_cost'
    | 'stock_quantity'
    | 'sku'
    | 'specifications'
  > & { selling_mode?: Product['selling_mode'] };
  /** Saved wholesale price levels and variations (edit only). */
  existingTerms?: ProductTerms;
  existingImageUrl?: string | null;
  existingImages?: { id?: string; image_url: string; is_primary?: boolean | null; display_order?: number | null }[];
}) {
  const router = useRouter();
  const isEdit = Boolean(existingProduct);

  const [values, setValues] = useState<FormValues>({
    name: existingProduct?.name ?? '',
    description: existingProduct?.description ?? '',
    category_id: existingProduct?.category_id ?? '',
    b2c_price: existingProduct?.b2c_price?.toString() ?? '',
    b2b_price: existingProduct?.b2b_price?.toString() ?? '',
    b2c_moq: existingProduct?.b2c_moq?.toString() ?? '',
    moq: existingProduct?.moq?.toString() ?? '',
    shipping_cost: existingProduct?.shipping_cost?.toString() ?? '',
    stock_quantity: existingProduct?.stock_quantity?.toString() ?? '0',
    sku: existingProduct?.sku ?? '',
  });

  const [colors, setColors] = useState<string[]>(() => {
    const raw = existingProduct?.specifications?.colors;
    return Array.isArray(raw) ? raw : [];
  });
  const [sizes, setSizes] = useState<string[]>(() => {
    const raw = existingProduct?.specifications?.sizes;
    return Array.isArray(raw) ? raw : [];
  });
  const [sellingMode, setSellingMode] = useState<SellingMode>(() =>
    existingProduct ? sellingModeOf(existingProduct) : 'retail'
  );
  const sellsRetail = sellingMode !== 'wholesale';
  const sellsWholesale = sellingMode !== 'retail';

  const savedDrafts = useMemo(
    () => (existingTerms ? termsToDrafts(existingTerms) : { tiers: [], variants: [] }),
    [existingTerms]
  );
  const [tiers, setTiers] = useState<TierDraft[]>(savedDrafts.tiers);
  const [trackVariants, setTrackVariants] = useState(savedDrafts.variants.length > 0);
  const [variantEdits, setVariantEdits] = useState<VariantDraft[]>(savedDrafts.variants);
  const [openVariantLevels, setOpenVariantLevels] = useState<string | null>(null);

  // One row per colour x size combination, keeping what was already typed.
  const variantDrafts = useMemo(
    () => (trackVariants ? buildVariantDrafts(colors, sizes, variantEdits) : []),
    [trackVariants, colors, sizes, variantEdits]
  );
  const variantStockTotal = variantDrafts.reduce(
    (sum, v) => sum + Math.max(0, Math.floor(Number(v.stock_quantity) || 0)),
    0
  );
  const patchVariant = (name: string, patch: Partial<VariantDraft>) =>
    setVariantEdits(variantDrafts.map((v) => (draftName(v) === name ? { ...v, ...patch } : v)));

  // The supplier's own names for the two option groups, e.g. "Pattern" / "Capacity".
  const [optionLabels, setOptionLabels] = useState(() =>
    optionLabelsOf(existingProduct?.specifications)
  );
  const firstLabel = optionLabels.color.trim() || 'Colour';
  const secondLabel = optionLabels.size.trim() || 'Size';
  const firstIsColour = /^colou?rs?$/i.test(firstLabel);
  const secondIsSize = /^sizes?$/i.test(secondLabel);

  // Pictures chosen for variations but not uploaded yet, by variation name.
  const [variantFiles, setVariantFiles] = useState<Record<string, { file: File; preview: string }>>({});
  const pickVariantImage = (name: string, file: File | undefined) => {
    if (!file) return;
    setVariantFiles((prev) => ({ ...prev, [name]: { file, preview: URL.createObjectURL(file) } }));
  };
  const clearVariantImage = (name: string) => {
    setVariantFiles((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });
    patchVariant(name, { image_url: '' });
  };

  const [customColor, setCustomColor] = useState('');
  const [customSize, setCustomSize] = useState('');

  const [images, setImages] = useState<GalleryImage[]>(() => {
    if (existingImages && existingImages.length > 0) {
      return existingImages.map((img, idx) => ({
        id: img.id,
        url: img.image_url,
        is_primary: img.is_primary ?? idx === 0,
      }));
    }
    if (existingImageUrl) {
      return [{ url: existingImageUrl, is_primary: true }];
    }
    return [];
  });
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleColor = (name: string) => {
    if (colors.includes(name)) {
      setColors(colors.filter((c) => c !== name));
    } else {
      setColors([...colors, name]);
    }
  };

  const handleAddCustomColor = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = customColor.trim();
    if (!trimmed) return;
    if (!colors.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
      setColors([...colors, trimmed]);
    }
    setCustomColor('');
  };

  const removeColor = (name: string) => {
    setColors(colors.filter((c) => c !== name));
  };

  const toggleSize = (name: string) => {
    if (sizes.includes(name)) {
      setSizes(sizes.filter((s) => s !== name));
    } else {
      setSizes([...sizes, name]);
    }
  };

  const handleAddCustomSize = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = customSize.trim();
    if (!trimmed) return;
    if (!sizes.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setSizes([...sizes, trimmed]);
    }
    setCustomSize('');
  };

  const removeSize = (name: string) => {
    setSizes(sizes.filter((s) => s !== name));
  };

  const set = (field: keyof FormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setValues((v) => ({ ...v, [field]: e.target.value }));

  const handleImagesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const newItems: GalleryImage[] = files.map((file, idx) => ({
      url: URL.createObjectURL(file),
      file,
      is_primary: images.length === 0 && idx === 0,
    }));

    setImages((prev) => {
      const combined = [...prev, ...newItems];
      if (!combined.some((x) => x.is_primary) && combined.length > 0) {
        combined[0].is_primary = true;
      }
      return combined;
    });

    e.target.value = '';
  };

  const setPrimaryImage = (index: number) => {
    setImages((prev) =>
      prev.map((img, i) => ({
        ...img,
        is_primary: i === index,
      }))
    );
  };

  const removeImage = (index: number) => {
    setImages((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (next.length > 0 && !next.some((x) => x.is_primary)) {
        next[0].is_primary = true;
      }
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const problem =
      trackVariants && variantDrafts.length === 0
        ? 'Add at least one variation to track stock per variation, or switch that option off.'
        : validateTerms({
            sellingMode,
            b2cPrice: values.b2c_price,
            b2bPrice: values.b2b_price,
            moq: values.moq,
            tiers,
            variants: variantDrafts,
          });
    if (problem) {
      setError(problem);
      setSaving(false);
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    try {
      const supabase = createClient();
      const supplierIdForWrite = await getOrCreateSupplierId(supabase, userId, businessNameFallback);

      const specifications = {
        ...(existingProduct?.specifications && typeof existingProduct.specifications === 'object'
          ? existingProduct.specifications
          : {}),
        colors: colors.map((c) => c.trim()).filter(Boolean),
        sizes: sizes.map((s) => s.trim()).filter(Boolean),
        option_labels: { color: firstLabel, size: secondLabel },
      };

      const payload = {
        name: values.name,
        description: values.description || null,
        category_id: values.category_id || null,
        selling_mode: sellingMode,
        // A price that does not apply to the chosen selling option is cleared.
        b2c_price: sellsRetail ? Number(values.b2c_price) : null,
        b2b_price: sellsWholesale && values.b2b_price ? Number(values.b2b_price) : null,
        // Blank or below 1 means "no minimum".
        b2c_moq: sellsRetail ? Math.max(1, Math.floor(Number(values.b2c_moq) || 1)) : 1,
        moq: sellsWholesale ? Math.max(1, Math.floor(Number(values.moq) || 1)) : 1,
        shipping_cost: values.shipping_cost ? Number(values.shipping_cost) : 0,
        // With variations the product's stock is their total.
        stock_quantity: trackVariants ? variantStockTotal : Number(values.stock_quantity),
        sku: values.sku || null,
        specifications,
      };

      let productId = existingProduct?.id;

      if (isEdit && productId) {
        /*
          Scope the write to the caller's own supplier row, and check that a row
          came back. Products SELECT is open to all authenticated users, so
          without the supplier_id filter a crafted id could target someone
          else's product; and an RLS-filtered UPDATE returns error:null with 0
          rows, which previously looked like a successful save.
        */
        const ownerId = supplierId ?? supplierIdForWrite;
        const { data: updated, error: updateError } = await supabase
          .from('products')
          .update(payload)
          .eq('id', productId)
          .eq('supplier_id', ownerId)
          .select('id');
        if (updateError) throw new Error(updateError.message);
        if (!updated || updated.length === 0) {
          throw new Error('That product could not be updated — it may belong to another supplier.');
        }
      } else {
        const { data: created, error: insertError } = await supabase
          .from('products')
          .insert({
            ...payload,
            supplier_id: supplierIdForWrite,
            slug: `${slugify(values.name)}-${Date.now()}`,
            currency: 'USD',
            is_active: true,
            is_featured: false,
          })
          .select('id')
          .single();
        if (insertError || !created) throw new Error(insertError?.message ?? 'Failed to create product');
        productId = created.id;
      }

      if (productId) {
        // Upload the pictures chosen for variations, then save them with the rows.
        const variantsToSave: VariantDraft[] = [];
        for (let i = 0; i < variantDrafts.length; i++) {
          const draft = variantDrafts[i];
          const picked = variantFiles[draftName(draft)];
          if (!picked) {
            variantsToSave.push(draft);
            continue;
          }
          const file = await compressImage(picked.file);
          const ext = file.name.split('.').pop() || 'jpg';
          const path = `${userId}/variant-${Date.now()}-${i}.${ext}`;
          const { error: uploadError } = await supabase.storage
            .from('product-images')
            .upload(path, file, { contentType: file.type, cacheControl: '31536000' });
          if (uploadError) {
            throw new Error(`The picture for "${draftName(draft)}" could not be uploaded: ${uploadError.message}`);
          }
          const { data: pubData } = supabase.storage.from('product-images').getPublicUrl(path);
          variantsToSave.push({ ...draft, image_url: pubData.publicUrl });
        }

        await saveProductTerms(supabase, productId, {
          sellingMode,
          tiers: sellsWholesale ? tiers : [],
          variants: variantsToSave,
        });
      }

      if (productId && images.length > 0) {
        // Upload any newly selected files to Supabase storage
        const savedImages: { url: string; is_primary: boolean; display_order: number }[] = [];

        for (let i = 0; i < images.length; i++) {
          const item = images[i];
          if (item.file) {
            const file = await compressImage(item.file);
            const ext = file.name.split('.').pop() || 'jpg';
            const path = `${userId}/${Date.now()}-${i}.${ext}`;
            // Each upload gets a unique path, so browsers may keep it for a year.
            const { error: uploadError } = await supabase.storage
              .from('product-images')
              .upload(path, file, { contentType: file.type, cacheControl: '31536000' });

            if (uploadError) {
              console.error('Image upload failed for item', i, uploadError);
            } else {
              const { data: pubData } = supabase.storage.from('product-images').getPublicUrl(path);
              savedImages.push({
                url: pubData.publicUrl,
                is_primary: item.is_primary,
                display_order: i + 1,
              });
            }
          } else {
            savedImages.push({
              url: item.url,
              is_primary: item.is_primary,
              display_order: i + 1,
            });
          }
        }

        if (savedImages.length > 0) {
          // Delete existing image rows and insert updated gallery
          await supabase.from('product_images').delete().eq('product_id', productId);
          await supabase.from('product_images').insert(
            savedImages.map((img) => ({
              product_id: productId,
              image_url: img.url,
              is_primary: img.is_primary,
              display_order: img.display_order,
            }))
          );
        }
      }

      router.push('/supplier/products');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-4">
      {error && (
        <div className="rounded-md bg-error-light/40 px-3 py-2 text-md font-medium text-error-dark">{error}</div>
      )}

      <Input id="pf-name" label="Name" required value={values.name} onChange={set('name')} />

      <Textarea
        id="pf-description"
        label="Description"
        rows={3}
        value={values.description}
        onChange={set('description')}
      />

      <Select id="pf-category" label="Category" value={values.category_id} onChange={set('category_id')}>
        <option value="">Select category…</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>

      {/* Selling option */}
      <fieldset className="space-y-2">
        <legend className="text-md font-bold text-content-primary">How is this product sold?</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {SELLING_OPTIONS.map((option) => {
            const active = sellingMode === option.value;
            return (
              <label
                key={option.value}
                className={cn(
                  'flex cursor-pointer flex-col gap-0.5 rounded-xl border p-3 transition-colors',
                  active ? 'border-2 border-secondary bg-surface-tint' : 'border-edge bg-surface hover:border-content-tertiary'
                )}
              >
                <span className="flex items-center gap-2 text-md font-bold text-content-primary">
                  <input
                    type="radio"
                    name="pf-selling-mode"
                    value={option.value}
                    checked={active}
                    onChange={() => setSellingMode(option.value)}
                    className="accent-secondary"
                  />
                  {option.title}
                </span>
                <span className="text-xs text-content-tertiary">{option.hint}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {sellsRetail && (
        <div className="grid grid-cols-2 gap-4">
          <Input
            id="pf-b2c-price"
            label="Retail price"
            required
            type="number"
            min={0}
            step="0.01"
            value={values.b2c_price}
            onChange={set('b2c_price')}
          />
          <Input
            id="pf-minimum-order-qty-b2c"
            label="Retail minimum order"
            type="number"
            min={1}
            step={1}
            placeholder="1"
            value={values.b2c_moq}
            onChange={set('b2c_moq')}
          />
        </div>
      )}

      {sellsWholesale && (
        <div className="space-y-3 rounded-xl border border-edge bg-surface-tint/50 p-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              id="pf-b2b-price"
              label="Wholesale price"
              required
              type="number"
              min={0}
              step="0.01"
              value={values.b2b_price}
              onChange={set('b2b_price')}
            />
            <Input
              id="pf-minimum-order-qty-b2b"
              label="Wholesale minimum order"
              type="number"
              min={1}
              step={1}
              placeholder="1"
              value={values.moq}
              onChange={set('moq')}
            />
          </div>
          <p className="text-xs text-content-tertiary">
            Business accounts pay the wholesale price from the wholesale minimum. The minimum is
            counted across all variations of the product together.
          </p>

          <TierEditor
            idPrefix="pf-tier"
            title="Wholesale price levels (optional)"
            hint="A lower price from a higher quantity. The level reached applies to the whole quantity."
            tiers={tiers}
            onChange={setTiers}
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        {trackVariants ? (
          <Input
            id="pf-stock-quantity"
            label="Stock quantity (total of variations)"
            type="number"
            value={String(variantStockTotal)}
            readOnly
            disabled
          />
        ) : (
          <Input
            id="pf-stock-quantity"
            label="Stock quantity"
            required
            type="number"
            min={0}
            value={values.stock_quantity}
            onChange={set('stock_quantity')}
          />
        )}
        <Input id="pf-sku" label="SKU" value={values.sku} onChange={set('sku')} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <Input
          id="pf-shipping-cost"
          label="Shipping cost"
          type="number"
          step="0.01"
          value={values.shipping_cost}
          onChange={set('shipping_cost')}
        />
      </div>

      {/* Product Variants: Colours & Sizes */}
      <div className="space-y-4 rounded-xl border border-edge bg-surface-tint/50 p-4">
        <div>
          <h3 className="text-base font-bold text-content-primary">Product Variants & Options</h3>
          <p className="text-sm text-content-tertiary">
            Add the options shoppers choose from. Name each option as you like (Colour, Pattern,
            Model, Capacity…) and type your own values. Every combination becomes a variation.
          </p>
        </div>

        {/* Colours */}
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-md font-bold text-content-primary">
            <Palette size={16} className="text-secondary" />
            Option 1
          </label>
          <input
            type="text"
            aria-label="Name of option 1"
            placeholder="Option name (e.g. Colour, Pattern, Model)"
            maxLength={30}
            value={optionLabels.color}
            onChange={(e) => setOptionLabels((prev) => ({ ...prev, color: e.target.value }))}
            className="w-full max-w-xs rounded-xl border border-edge bg-surface px-3 py-1.5 text-md font-bold text-content-primary placeholder:font-normal placeholder:text-content-tertiary focus:border-secondary focus:outline-none"
          />

          {/* Quick presets, only while this option is a colour */}
          <div className={firstIsColour ? 'flex flex-wrap gap-1.5' : 'hidden'}>
            {PRESET_COLORS.map((col) => {
              const active = colors.includes(col.name);
              return (
                <button
                  key={col.name}
                  type="button"
                  onClick={() => toggleColor(col.name)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold transition-all ${
                    active
                      ? 'border-2 border-secondary bg-surface text-content-primary shadow-sm'
                      : 'border border-edge bg-surface text-content-secondary hover:border-content-tertiary'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full ${
                      col.border ? 'border border-edge-dark' : ''
                    }`}
                    style={{ backgroundColor: col.hex }}
                  />
                  {col.name}
                </button>
              );
            })}
          </div>

          {/* Custom color input */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder={firstIsColour ? 'Your own colour (e.g. Lavender, Rose Gold)' : `Add a value for ${firstLabel}`}
              value={customColor}
              onChange={(e) => setCustomColor(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomColor();
                }
              }}
              className="flex-1 rounded-xl border border-edge bg-surface px-3 py-1.5 text-md text-content-primary placeholder:text-content-tertiary focus:border-secondary focus:outline-none"
            />
            <button
              type="button"
              onClick={() => handleAddCustomColor()}
              className="inline-flex items-center gap-1 rounded-xl bg-surface border border-edge px-3 py-1.5 text-sm font-bold text-content-primary hover:bg-surface-tint"
            >
              <Plus size={14} /> Add
            </button>
          </div>

          {/* Selected colors pills */}
          {colors.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs font-bold text-content-tertiary">Selected:</span>
              {colors.map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 rounded-pill bg-secondary/10 px-2.5 py-0.5 text-sm font-bold text-secondary"
                >
                  {c}
                  <button
                    type="button"
                    onClick={() => removeColor(c)}
                    className="hover:text-error"
                    title={`Remove ${c}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <hr className="border-edge" />

        {/* Sizes */}
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-md font-bold text-content-primary">
            <Ruler size={16} className="text-secondary" />
            Option 2 (optional)
          </label>
          <input
            type="text"
            aria-label="Name of option 2"
            placeholder="Option name (e.g. Size, Capacity, Material)"
            maxLength={30}
            value={optionLabels.size}
            onChange={(e) => setOptionLabels((prev) => ({ ...prev, size: e.target.value }))}
            className="w-full max-w-xs rounded-xl border border-edge bg-surface px-3 py-1.5 text-md font-bold text-content-primary placeholder:font-normal placeholder:text-content-tertiary focus:border-secondary focus:outline-none"
          />

          {/* Apparel presets, only while this option is a size */}
          <div className={secondIsSize ? 'flex flex-wrap gap-1.5' : 'hidden'}>
            {PRESET_SIZES.map((sz) => {
              const active = sizes.includes(sz);
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() => toggleSize(sz)}
                  className={`inline-flex items-center rounded-xl px-2.5 py-1 text-sm font-bold transition-all ${
                    active
                      ? 'border-2 border-secondary bg-surface text-secondary shadow-sm'
                      : 'border border-edge bg-surface text-content-secondary hover:border-content-tertiary'
                  }`}
                >
                  {sz}
                </button>
              );
            })}
          </div>

          {/* Shoe / number presets */}
          <div className={secondIsSize ? 'flex flex-wrap items-center gap-1.5' : 'hidden'}>
            <span className="text-xs font-bold text-content-tertiary">Shoes:</span>
            {PRESET_SHOE_SIZES.map((sz) => {
              const active = sizes.includes(sz);
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() => toggleSize(sz)}
                  className={`inline-flex items-center rounded-xl px-2 py-0.5 text-xs font-bold transition-all ${
                    active
                      ? 'border-2 border-secondary bg-surface text-secondary shadow-sm'
                      : 'border border-edge bg-surface text-content-secondary hover:border-content-tertiary'
                  }`}
                >
                  {sz}
                </button>
              );
            })}
          </div>

          {/* Custom size input */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder={secondIsSize ? 'Your own size (e.g. One Size, 32W x 34L, 250ml)' : `Add a value for ${secondLabel}`}
              value={customSize}
              onChange={(e) => setCustomSize(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomSize();
                }
              }}
              className="flex-1 rounded-xl border border-edge bg-surface px-3 py-1.5 text-md text-content-primary placeholder:text-content-tertiary focus:border-secondary focus:outline-none"
            />
            <button
              type="button"
              onClick={() => handleAddCustomSize()}
              className="inline-flex items-center gap-1 rounded-xl bg-surface border border-edge px-3 py-1.5 text-sm font-bold text-content-primary hover:bg-surface-tint"
            >
              <Plus size={14} /> Add
            </button>
          </div>

          {/* Selected sizes pills */}
          {sizes.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs font-bold text-content-tertiary">Selected:</span>
              {sizes.map((s) => (
                <span
                  key={s}
                  className="inline-flex items-center gap-1 rounded-pill bg-secondary/10 px-2.5 py-0.5 text-sm font-bold text-secondary"
                >
                  {s}
                  <button
                    type="button"
                    onClick={() => removeSize(s)}
                    className="hover:text-error"
                    title={`Remove ${s}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Variations with their own SKU, stock and prices */}
      <div className="space-y-3 rounded-xl border border-edge bg-surface p-4">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={trackVariants}
            onChange={(e) => setTrackVariants(e.target.checked)}
            className="mt-1 accent-secondary"
          />
          <span>
            <span className="block text-md font-bold text-content-primary">
              Picture, stock and SKU per variation
            </span>
            <span className="block text-xs text-content-tertiary">
              One row for every combination of the options above, each with its own picture,
              stock and SKU. Prices left empty use the product&rsquo;s prices.
            </span>
          </span>
        </label>

        {trackVariants && variantDrafts.length === 0 && (
          <p className="rounded-md bg-warning/10 px-3 py-2 text-sm font-semibold text-warning">
            Add at least one value to an option above to create variations.
          </p>
        )}

        {trackVariants && variantDrafts.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-separate border-spacing-y-1.5 text-sm">
              <thead>
                <tr className="text-left text-xs font-bold uppercase tracking-[0.4px] text-content-tertiary">
                  <th className="pr-2">Picture</th>
                  <th className="pr-2">Variation</th>
                  <th className="pr-2">SKU</th>
                  <th className="pr-2">Stock</th>
                  {sellsRetail && <th className="pr-2">Retail price</th>}
                  {sellsWholesale && <th className="pr-2">Wholesale price</th>}
                  {sellsWholesale && <th />}
                </tr>
              </thead>
              <tbody>
                {variantDrafts.map((variant) => {
                  const name = draftName(variant);
                  const cell =
                    'w-full rounded-lg border border-edge bg-surface px-2 py-1.5 text-sm text-content-primary focus:border-secondary focus:outline-none';
                  const levelsOpen = openVariantLevels === name;
                  return (
                    <tr key={name} className="align-top">
                      <td className="w-16 pr-2">
                        <label
                          title={`Picture for ${name}`}
                          className="relative flex h-12 w-12 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-dashed border-edge bg-surface-tint hover:border-secondary"
                        >
                          {variantFiles[name]?.preview || variant.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={variantFiles[name]?.preview || variant.image_url}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Upload size={14} className="text-content-tertiary" />
                          )}
                          <input
                            type="file"
                            accept="image/*"
                            aria-label={`Picture for ${name}`}
                            className="sr-only"
                            onChange={(e) => {
                              pickVariantImage(name, e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {(variantFiles[name] || variant.image_url) && (
                          <button
                            type="button"
                            onClick={() => clearVariantImage(name)}
                            className="mt-0.5 block text-2xs font-bold text-error hover:underline"
                          >
                            Remove
                          </button>
                        )}
                      </td>
                      <td className="pr-2 pt-1.5 font-bold text-content-primary notranslate" translate="no">
                        {name}
                      </td>
                      <td className="pr-2">
                        <input
                          aria-label={`SKU for ${name}`}
                          className={cell}
                          value={variant.sku}
                          onChange={(e) => patchVariant(name, { sku: e.target.value })}
                        />
                      </td>
                      <td className="w-24 pr-2">
                        <input
                          aria-label={`Stock for ${name}`}
                          className={cell}
                          type="number"
                          min={0}
                          step={1}
                          value={variant.stock_quantity}
                          onChange={(e) => patchVariant(name, { stock_quantity: e.target.value })}
                        />
                      </td>
                      {sellsRetail && (
                        <td className="w-28 pr-2">
                          <input
                            aria-label={`Retail price for ${name}`}
                            className={cell}
                            type="number"
                            min={0}
                            step="0.01"
                            placeholder={values.b2c_price || '—'}
                            value={variant.b2c_price}
                            onChange={(e) => patchVariant(name, { b2c_price: e.target.value })}
                          />
                        </td>
                      )}
                      {sellsWholesale && (
                        <td className="w-28 pr-2">
                          <input
                            aria-label={`Wholesale price for ${name}`}
                            className={cell}
                            type="number"
                            min={0}
                            step="0.01"
                            placeholder={values.b2b_price || '—'}
                            value={variant.b2b_price}
                            onChange={(e) => patchVariant(name, { b2b_price: e.target.value })}
                          />
                        </td>
                      )}
                      {sellsWholesale && (
                        <td className="min-w-[150px]">
                          <button
                            type="button"
                            onClick={() => setOpenVariantLevels(levelsOpen ? null : name)}
                            className="rounded-lg border border-edge bg-surface px-2 py-1.5 text-xs font-bold text-content-primary hover:bg-surface-tint"
                          >
                            {variant.tiers.length > 0
                              ? `Own price levels (${variant.tiers.length})`
                              : 'Own price levels'}
                          </button>
                          {levelsOpen && (
                            <div className="mt-2">
                              <TierEditor
                                idPrefix={`pf-vtier-${name}`}
                                title={`Price levels for ${name}`}
                                hint="Leave empty to use the product's price levels."
                                tiers={variant.tiers}
                                onChange={(next) => patchVariant(name, { tiers: next })}
                              />
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-edge bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <label className="text-md font-bold text-content-primary">
              Product Images ({images.length})
            </label>
            <p className="text-xs text-content-tertiary">
              Add multiple pictures for different colors, sizes, and angles. Click &ldquo;Make Cover&rdquo; to set the primary photo.
            </p>
          </div>
          <label
            htmlFor="pf-product-images"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-edge bg-surface-page px-3 py-1.5 text-xs font-bold text-content-primary shadow-2xs hover:border-primary hover:text-primary transition-colors"
          >
            <Upload size={14} />
            <span>Add Photos</span>
          </label>
          <input
            id="pf-product-images"
            type="file"
            multiple
            accept="image/*"
            onChange={handleImagesChange}
            className="sr-only"
          />
        </div>

        {images.length === 0 ? (
          <label
            htmlFor="pf-product-images"
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-edge py-8 hover:bg-surface-page/40 transition-colors"
          >
            <Upload size={28} className="text-content-tertiary" />
            <span className="text-sm font-semibold text-content-secondary">
              Click to choose multiple product photos
            </span>
            <span className="text-2xs text-content-tertiary">
              Supports JPG, PNG, WEBP for multiple color and size variants
            </span>
          </label>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {images.map((img, idx) => (
              <div
                key={img.url + idx}
                className={cn(
                  'group relative flex flex-col overflow-hidden rounded-xl border bg-surface-page transition-all',
                  img.is_primary ? 'border-primary ring-2 ring-primary/20' : 'border-edge'
                )}
              >
                <div className="relative aspect-square w-full overflow-hidden bg-surface-tint">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.url}
                    alt={`Product ${idx + 1}`}
                    className="h-full w-full object-cover"
                  />
                  {img.is_primary && (
                    <span className="absolute left-1.5 top-1.5 rounded-md bg-primary px-1.5 py-0.5 text-3xs font-extrabold uppercase text-white shadow-xs">
                      Primary
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeImage(idx)}
                    className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-black/60 text-white opacity-0 transition-opacity hover:bg-error group-hover:opacity-100"
                    title="Remove image"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                <div className="p-1.5">
                  {!img.is_primary ? (
                    <button
                      type="button"
                      onClick={() => setPrimaryImage(idx)}
                      className="w-full rounded-md border border-edge bg-surface py-1 text-3xs font-bold text-content-secondary hover:border-primary hover:text-primary transition-colors"
                    >
                      Make Cover
                    </button>
                  ) : (
                    <span className="block text-center text-3xs font-bold text-primary py-1">
                      Cover Photo
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <Button type="submit" loading={saving}>
          {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create product'}
        </Button>

        {isEdit && existingProduct && (
          <Button
            type="button"
            variant="outline"
            className="border-error text-error hover:bg-error/10 hover:text-error"
            onClick={() => setConfirmDelete(true)}
            disabled={saving || deleting}
          >
            <Trash2 size={16} /> Delete product
          </Button>
        )}
      </div>

      {isEdit && existingProduct && (
        <Modal
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title="Delete Product?"
        >
          <div className="space-y-4">
            <p className="text-md leading-6 text-content-secondary">
              Are you sure you want to permanently delete{' '}
              <strong className="text-content-primary">{existingProduct.name}</strong>? This action
              cannot be undone.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <Button
                variant="outline"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                className="bg-error hover:bg-error/90 text-white"
                loading={deleting}
                onClick={async () => {
                  setDeleting(true);
                  const supabase = createClient();
                  const { error: delError } = await supabase
                    .from('products')
                    .delete()
                    .eq('id', existingProduct.id);

                  setDeleting(false);
                  if (delError) {
                    setError(delError.message);
                    setConfirmDelete(false);
                    return;
                  }
                  router.push('/supplier/products');
                  router.refresh();
                }}
              >
                Delete
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </form>
  );
}

/** Rows of "from quantity -> unit price". */
function TierEditor({
  idPrefix,
  title,
  hint,
  tiers,
  onChange,
}: {
  idPrefix: string;
  title: string;
  hint: string;
  tiers: TierDraft[];
  onChange: (next: TierDraft[]) => void;
}) {
  const cell =
    'w-full rounded-lg border border-edge bg-surface px-2 py-1.5 text-sm text-content-primary focus:border-secondary focus:outline-none';
  const patch = (index: number, change: Partial<TierDraft>) =>
    onChange(tiers.map((tier, i) => (i === index ? { ...tier, ...change } : tier)));

  return (
    <div className="space-y-2">
      <div>
        <p className="text-sm font-bold text-content-primary">{title}</p>
        <p className="text-xs text-content-tertiary">{hint}</p>
      </div>

      {tiers.map((tier, index) => (
        <div key={index} className="flex items-center gap-2">
          <span className="text-xs font-semibold text-content-tertiary">From</span>
          <input
            id={`${idPrefix}-qty-${index}`}
            aria-label="From quantity"
            className={cell}
            type="number"
            min={1}
            step={1}
            placeholder="Quantity"
            value={tier.min_quantity}
            onChange={(e) => patch(index, { min_quantity: e.target.value })}
          />
          <span className="text-xs font-semibold text-content-tertiary">units:</span>
          <input
            id={`${idPrefix}-price-${index}`}
            aria-label="Unit price"
            className={cell}
            type="number"
            min={0}
            step="0.01"
            placeholder="Unit price"
            value={tier.unit_price}
            onChange={(e) => patch(index, { unit_price: e.target.value })}
          />
          <button
            type="button"
            onClick={() => onChange(tiers.filter((_, i) => i !== index))}
            aria-label="Remove price level"
            className="shrink-0 rounded-lg p-1.5 text-error hover:bg-error/10"
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}

      <button
        type="button"
        onClick={() => onChange([...tiers, { min_quantity: '', unit_price: '' }])}
        className="inline-flex items-center gap-1 rounded-xl border border-edge bg-surface px-3 py-1.5 text-sm font-bold text-content-primary hover:bg-surface-tint"
      >
        <Plus size={14} /> Add price level
      </button>
    </div>
  );
}
