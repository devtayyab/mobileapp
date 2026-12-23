import { useState, useEffect, useMemo } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput, ActivityIndicator, Alert, Modal, KeyboardAvoidingView, Platform, Image
} from 'react-native';
import { router } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { ArrowLeft, Plus, AlertCircle, ChevronDown, ChevronUp, UploadCloud, X, Trash2, Star, Check } from 'lucide-react-native';
import * as ImagePicker from 'expo-image-picker';
import { decode } from 'base64-arraybuffer';
import { useTheme } from '@/contexts/ThemeContext';
import type { Palette } from '@/constants/Colors';
import { type SellingMode } from '@/lib/pricing';
import {
  buildVariantDrafts, draftName, saveProductTerms, validateTerms,
  type TierDraft, type VariantDraft,
} from '@/lib/product-terms';
import { OptionNameField, SellingModePicker, TierEditor, VariantEditor } from '@/components/ProductTermsEditor';
import { optionLabelsOf } from '@/lib/pricing';

type Category = {
  id: string;
  name: string;
};

type Country = {
  id: string;
  name: string;
};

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

type FormData = {
  name: string;
  description: string;
  category_id: string;
  b2c_price: string;
  b2b_price: string;
  moq: string;
  b2c_moq: string;
  stock_quantity: string;
  sku: string;
  image_url: string;
  shipping_cost: string;
  origin_country_id: string;
};

export default function AddProductScreen() {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);
  const { user, profile } = useAuth();
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [categories, setCategories] = useState<Category[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [supplierError, setSupplierError] = useState<string | null>(null);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [images, setImages] = useState<Array<{ url: string; is_primary: boolean }>>([]);
  const [customImageUrl, setCustomImageUrl] = useState('');

  // Colours and Sizes (Variants) state
  const [colors, setColors] = useState<string[]>([]);
  const [sizes, setSizes] = useState<string[]>([]);
  // The supplier's own names for the two option groups, e.g. "Pattern" / "Capacity".
  const [optionLabels, setOptionLabels] = useState(() => optionLabelsOf(null));
  const firstLabel = optionLabels.color.trim() || 'Colour';
  const secondLabel = optionLabels.size.trim() || 'Size';
  const firstIsColour = /^colou?rs?$/i.test(firstLabel);
  const secondIsSize = /^sizes?$/i.test(secondLabel);
  const [customColor, setCustomColor] = useState('');
  const [customSize, setCustomSize] = useState('');

  // How the product is sold: selling option, wholesale price levels, variations
  const [sellingMode, setSellingMode] = useState<SellingMode>('retail');
  const [tiers, setTiers] = useState<TierDraft[]>([]);
  const [trackVariants, setTrackVariants] = useState(false);
  const [variantDrafts, setVariantDrafts] = useState<VariantDraft[]>([]);
  const sellsRetail = sellingMode !== 'wholesale';
  const sellsWholesale = sellingMode !== 'retail';
  const hasOptions = colors.length > 0 || sizes.length > 0;
  const variantsOn = trackVariants && hasOptions;
  // One row per colour x size combination, keeping what was already typed.
  const variantRows = useMemo(
    () => (variantsOn ? buildVariantDrafts(colors, sizes, variantDrafts) : []),
    [variantsOn, colors, sizes, variantDrafts]
  );
  const variantStockTotal = variantRows.reduce((sum, v) => sum + (parseInt(v.stock_quantity) || 0), 0);
  const updateVariantRows = (rows: VariantDraft[]) =>
    setVariantDrafts((prev) => [
      ...rows,
      // Kept in case the colour or size is added back before saving.
      ...prev.filter((p) => !rows.some((r) => draftName(r) === draftName(p))),
    ]);

  const toggleColor = (name: string) => {
    if (colors.includes(name)) {
      setColors(colors.filter(c => c !== name));
    } else {
      setColors([...colors, name]);
    }
  };

  const handleAddCustomColor = () => {
    const trimmed = customColor.trim();
    if (!trimmed) return;
    if (!colors.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
      setColors([...colors, trimmed]);
    }
    setCustomColor('');
  };

  const removeColor = (name: string) => {
    setColors(colors.filter(c => c !== name));
  };

  const toggleSize = (name: string) => {
    if (sizes.includes(name)) {
      setSizes(sizes.filter(s => s !== name));
    } else {
      setSizes([...sizes, name]);
    }
  };

  const handleAddCustomSize = () => {
    const trimmed = customSize.trim();
    if (!trimmed) return;
    if (!sizes.some(s => s.toLowerCase() === trimmed.toLowerCase())) {
      setSizes([...sizes, trimmed]);
    }
    setCustomSize('');
  };

  const removeSize = (name: string) => {
    setSizes(sizes.filter(s => s !== name));
  };

  const [showAddCategoryModal, setShowAddCategoryModal] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);

  const [formData, setFormData] = useState<FormData>({
    name: '',
    description: '',
    category_id: '',
    b2c_price: '',
    b2b_price: '',
    moq: '1',
    b2c_moq: '1',
    stock_quantity: '',
    sku: '',
    image_url: '',
    shipping_cost: '0',
    origin_country_id: '',
  });

  const [errors, setErrors] = useState<Partial<FormData>>({});

  useEffect(() => {
    loadInitialData();
  }, [user?.id]);

  const handleAddCategory = async () => {
    if (!newCategoryName.trim()) {
      Alert.alert('Validation', 'Category name is required');
      return;
    }
    setAddingCategory(true);
    const slug = newCategoryName.trim().toLowerCase().replace(/\s+/g, '-');
    const { data, error } = await supabase.from('categories').insert([{
      name: newCategoryName.trim(),
      slug: slug,
      is_active: true,
      display_order: 0
    }]).select().single();

    if (error) {
      Alert.alert('Error', error.message || 'Could not create category');
    } else if (data) {
      setCategories(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name)));
      updateField('category_id', data.id);
      setShowAddCategoryModal(false);
      setNewCategoryName('');
    }
    setAddingCategory(false);
  };

  const loadInitialData = async () => {
    if (!user?.id) {
      setInitializing(false);
      return;
    }
    setInitializing(true);

    let { data: supplier } = await supabase
      .from('suppliers')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!supplier) {
      const businessName = profile?.company_name || profile?.full_name || profile?.email?.split('@')[0] || 'My Business';
      const { data: newSupplier, error: createError } = await supabase
        .from('suppliers')
        .insert({
          user_id: user.id,
          business_name: businessName,
          kyc_status: 'pending',
          is_active: true,
          commission_rate: 10,
        })
        .select('id')
        .single();

      if (createError) {
        setSupplierError('Could not initialize supplier profile. Please try again.');
        setInitializing(false);
        return;
      }
      supplier = newSupplier;
    }

    setSupplierId(supplier.id);

    // Load Categories
    const { data: catData } = await supabase.from('categories').select('id, name').eq('is_active', true).order('name');
    if (catData) setCategories(catData);

    // Load Countries
    const { data: countData } = await supabase.from('countries').select('id, name').eq('is_active', true).order('name');
    if (countData) setCountries(countData);

    setInitializing(false);
  };

  const validateForm = () => {
    const newErrors: Partial<FormData> = {};

    if (!formData.name.trim()) newErrors.name = 'Product name is required';

    if (!formData.category_id) newErrors.category_id = 'Please select a category';

    if (sellsRetail) {
      if (!formData.b2c_price.trim()) {
        newErrors.b2c_price = 'Retail price is required';
      } else if (isNaN(parseFloat(formData.b2c_price)) || parseFloat(formData.b2c_price) <= 0) {
        newErrors.b2c_price = 'Enter a valid price greater than 0';
      }
    }

    if (sellsWholesale) {
      if (!formData.b2b_price.trim()) {
        newErrors.b2b_price = 'Wholesale price is required';
      } else if (isNaN(parseFloat(formData.b2b_price)) || parseFloat(formData.b2b_price) <= 0) {
        newErrors.b2b_price = 'Enter a valid wholesale price';
      } else if (sellsRetail && parseFloat(formData.b2b_price) >= parseFloat(formData.b2c_price)) {
        newErrors.b2b_price = 'Wholesale price must be less than retail price';
      }
    }

    if (variantsOn) {
      // Stock is the total of the variations.
    } else if (!formData.stock_quantity.trim()) {
      newErrors.stock_quantity = 'Stock quantity is required';
    } else if (isNaN(parseInt(formData.stock_quantity)) || parseInt(formData.stock_quantity) < 0) {
      newErrors.stock_quantity = 'Enter a valid stock quantity';
    }

    if (formData.moq && (isNaN(parseInt(formData.moq)) || parseInt(formData.moq) < 1)) {
      newErrors.moq = 'MOQ must be at least 1';
    }

    if (formData.b2c_moq && (isNaN(parseInt(formData.b2c_moq)) || parseInt(formData.b2c_moq) < 1)) {
      newErrors.b2c_moq = 'Minimum order must be at least 1';
    }

    if (formData.shipping_cost && (isNaN(parseFloat(formData.shipping_cost)) || parseFloat(formData.shipping_cost) < 0)) {
      newErrors.shipping_cost = 'Enter a valid shipping cost';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validateForm()) {
      Alert.alert('Validation Error', 'Please fix the highlighted fields before submitting.');
      return;
    }

    const termsProblem = validateTerms({
      sellingMode,
      b2cPrice: formData.b2c_price,
      b2bPrice: formData.b2b_price,
      moq: formData.moq,
      tiers: sellsWholesale ? tiers : [],
      variants: variantRows,
    });
    if (termsProblem) {
      Alert.alert('Validation Error', termsProblem);
      return;
    }

    if (!supplierId) {
      Alert.alert('Error', 'Supplier profile not ready. Please try again.');
      return;
    }

    setLoading(true);

    try {
      const slug = formData.name.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') + '-' + Date.now();

      const specifications = {
        colors: colors.map((c) => c.trim()).filter(Boolean),
        sizes: sizes.map((s) => s.trim()).filter(Boolean),
        option_labels: { color: firstLabel, size: secondLabel },
      };

      const productData = {
        supplier_id: supplierId,
        name: formData.name.trim(),
        slug,
        description: formData.description.trim() || null,
        category_id: formData.category_id,
        selling_mode: sellingMode,
        b2c_price: sellsRetail ? parseFloat(formData.b2c_price) : null,
        b2b_price: sellsWholesale ? parseFloat(formData.b2b_price) : null,
        moq: formData.moq ? parseInt(formData.moq) : 1,
        b2c_moq: formData.b2c_moq ? parseInt(formData.b2c_moq) : 1,
        stock_quantity: variantsOn ? variantStockTotal : parseInt(formData.stock_quantity),
        sku: formData.sku.trim() || null,
        currency: 'USD',
        shipping_cost: formData.shipping_cost ? parseFloat(formData.shipping_cost) : 0,
        origin_country_id: formData.origin_country_id || null,
        specifications,
        is_active: true,
        is_featured: false,
      };

      const { data: product, error: productError } = await supabase
        .from('products')
        .insert([productData])
        .select()
        .single();

      if (productError) throw productError;

      // Price levels and variations (none when the switch is off).
      if (product) await saveProductTerms(supabase, product.id, {
        sellingMode,
        tiers: sellsWholesale ? tiers : [],
        variants: variantRows,
      });

      if (product && images.length > 0) {
        const rows = images.map((img, idx) => ({
          product_id: product.id,
          image_url: img.url,
          is_primary: img.is_primary,
          display_order: idx + 1,
        }));
        await supabase.from('product_images').insert(rows);
      } else if (product && formData.image_url.trim()) {
        await supabase.from('product_images').insert([{
          product_id: product.id,
          image_url: formData.image_url.trim(),
          is_primary: true,
          display_order: 1,
        }]);
      }

      Alert.alert('Product Added', 'Your product has been listed successfully.', [
        { text: 'Add Another', onPress: () => {
          setFormData({ name: '', description: '', category_id: '', b2c_price: '', b2b_price: '', moq: '1', b2c_moq: '1', stock_quantity: '', sku: '', image_url: '', shipping_cost: '0', origin_country_id: '' });
          setColors([]);
          setSizes([]);
          setSellingMode('retail');
          setTiers([]);
          setTrackVariants(false);
          setVariantDrafts([]);
          setImages([]);
          setCustomColor('');
          setCustomSize('');
          setOptionLabels(optionLabelsOf(null));
          setErrors({});
        }},
        { text: 'Done', onPress: () => router.canGoBack() ? router.back() : router.replace('/supplier/dashboard') },
      ]);
    } catch (error: any) {
      Alert.alert('Error', error.message || 'Failed to add product. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const updateField = (field: keyof FormData, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors(prev => ({ ...prev, [field]: undefined }));
  };

  const selectedCategory = categories.find(c => c.id === formData.category_id);
  const selectedCountry = countries.find(c => c.id === formData.origin_country_id);

  /** One picture for a variation: choose, upload, hand back its public URL. */
  const pickVariantImage = async (): Promise<string | null> => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
        base64: true,
      });
      const asset = result.canceled ? null : result.assets?.[0];
      if (!asset?.uri || !asset.base64) return null;

      const fileExt = asset.uri.split('.').pop() || 'jpg';
      const filePath = `${user?.id}/variant-${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;
      const { error } = await supabase.storage
        .from('product-images')
        .upload(filePath, decode(asset.base64), {
          contentType: `image/${fileExt === 'png' ? 'png' : 'jpeg'}`,
          cacheControl: '31536000',
        });
      if (error) throw error;
      return supabase.storage.from('product-images').getPublicUrl(filePath).data.publicUrl;
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'The picture could not be uploaded.');
      return null;
    }
  };

  const pickImages = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 0.8,
        base64: true,
        selectionLimit: 10,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        setUploadingImage(true);
        for (const asset of result.assets) {
          if (asset.uri && asset.base64) {
            await uploadSingleImage(asset.uri, asset.base64);
          }
        }
        setUploadingImage(false);
      }
    } catch (error) {
      Alert.alert('Error', 'Failed to pick image(s)');
      setUploadingImage(false);
    }
  };

  const uploadSingleImage = async (uri: string, base64Data: string) => {
    try {
      const fileExt = uri.split('.').pop() || 'jpg';
      const fileName = `${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;
      const filePath = `${user?.id}/${fileName}`;

      const { error } = await supabase.storage
        .from('product-images')
        .upload(filePath, decode(base64Data), {
          contentType: `image/${fileExt === 'png' ? 'png' : 'jpeg'}`,
          // Each upload gets a unique path, so it can be cached for a year.
          cacheControl: '31536000',
        });

      if (error) throw error;

      const { data: { publicUrl } } = supabase.storage
        .from('product-images')
        .getPublicUrl(filePath);

      setImages((prev) => {
        const isFirst = prev.length === 0;
        const next = [...prev, { url: publicUrl, is_primary: isFirst }];
        if (isFirst) updateField('image_url', publicUrl);
        return next;
      });
    } catch (err: any) {
      console.error('Image upload failed:', err);
    }
  };

  const addImageUrl = () => {
    const trimmed = customImageUrl.trim();
    if (!trimmed) return;
    setImages((prev) => {
      const isFirst = prev.length === 0;
      const next = [...prev, { url: trimmed, is_primary: isFirst }];
      if (isFirst) updateField('image_url', trimmed);
      return next;
    });
    setCustomImageUrl('');
  };

  const setPrimaryImage = (index: number) => {
    setImages((prev) => {
      const next = prev.map((img, idx) => ({ ...img, is_primary: idx === index }));
      if (next[index]) updateField('image_url', next[index].url);
      return next;
    });
  };

  const removeImage = (index: number) => {
    setImages((prev) => {
      const wasPrimary = prev[index]?.is_primary;
      const next = prev.filter((_, idx) => idx !== index);
      if (wasPrimary && next.length > 0) {
        next[0].is_primary = true;
        updateField('image_url', next[0].url);
      } else if (next.length === 0) {
        updateField('image_url', '');
      }
      return next;
    });
  };

  if (initializing) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#1D4ED8" />
        <Text style={styles.loadingText}>Setting up supplier profile...</Text>
      </View>
    );
  }

  if (supplierError) {
    return (
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.canGoBack() ? router.back() : router.replace('/supplier/dashboard')} style={styles.backBtn}>
            <ArrowLeft size={22} color="#111827" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Add New Product</Text>
          <View style={{ width: 40 }} />
        </View>
        <View style={styles.errorContainer}>
          <AlertCircle size={48} color="#EF4444" />
          <Text style={styles.errorTitle}>Setup Failed</Text>
          <Text style={styles.errorSub}>{supplierError}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={loadInitialData}>
            <Text style={styles.retryBtnText}>Retry</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.canGoBack() ? router.back() : router.replace('/supplier/dashboard')} style={styles.backBtn}>
          <ArrowLeft size={22} color="#111827" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Add New Product</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <View style={styles.form}>
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Basic Info</Text>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Product Name <Text style={styles.required}>*</Text></Text>
              <TextInput
                style={[styles.input, errors.name && styles.inputError]}
                placeholder="e.g. Premium Cotton T-Shirt"
                placeholderTextColor="#94A3B8"
                value={formData.name}
                onChangeText={(t) => updateField('name', t)}
              />
              {errors.name && <FieldError text={errors.name} />}
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Description</Text>
              <TextInput
                style={[styles.input, styles.textArea]}
                placeholder="Describe your product..."
                placeholderTextColor="#94A3B8"
                value={formData.description}
                onChangeText={(t) => updateField('description', t)}
                multiline
                numberOfLines={4}
                textAlignVertical="top"
              />
            </View>

            <View style={styles.fieldGroup}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 6 }}>
                <Text style={[styles.label, { marginBottom: 0 }]}>Category <Text style={styles.required}>*</Text></Text>
                <TouchableOpacity onPress={() => setShowAddCategoryModal(true)}>
                  <Text style={{ fontSize: 13, fontWeight: '600', color: '#1D4ED8' }}>+ Add New</Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                style={[styles.selectBtn, errors.category_id && styles.inputError]}
                onPress={() => setShowCategoryPicker(!showCategoryPicker)}
              >
                <Text style={[styles.selectBtnText, !selectedCategory && styles.placeholderText]}>
                  {selectedCategory ? selectedCategory.name : 'Select a category'}
                </Text>
                {showCategoryPicker ? <ChevronUp size={18} color="#64748B" /> : <ChevronDown size={18} color="#64748B" />}
              </TouchableOpacity>
              {errors.category_id && <FieldError text={errors.category_id} />}
              {showCategoryPicker && (
                <View style={styles.categoryDropdown}>
                  {categories.map((cat) => (
                    <TouchableOpacity
                      key={cat.id}
                      style={[styles.categoryOption, formData.category_id === cat.id && styles.categoryOptionActive]}
                      onPress={() => { updateField('category_id', cat.id); setShowCategoryPicker(false); }}
                    >
                      <Text style={[styles.categoryOptionText, formData.category_id === cat.id && styles.categoryOptionTextActive]}>
                        {cat.name}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>

            <View style={[styles.fieldGroup, { marginTop: 16 }]}>
              <Text style={styles.label}>Country of Origin</Text>
              <TouchableOpacity
                style={[styles.selectBtn, errors.origin_country_id && styles.inputError]}
                onPress={() => setShowCountryPicker(!showCountryPicker)}
              >
                <Text style={[styles.selectBtnText, !selectedCountry && styles.placeholderText]}>
                  {selectedCountry ? selectedCountry.name : 'Select a country'}
                </Text>
                {showCountryPicker ? <ChevronUp size={18} color="#64748B" /> : <ChevronDown size={18} color="#64748B" />}
              </TouchableOpacity>
              {errors.origin_country_id && <FieldError text={errors.origin_country_id} />}
              {showCountryPicker && (
                <View style={styles.categoryDropdown}>
                  {countries.map((cnt) => (
                    <TouchableOpacity
                      key={cnt.id}
                      style={[styles.categoryOption, formData.origin_country_id === cnt.id && styles.categoryOptionActive]}
                      onPress={() => { updateField('origin_country_id', cnt.id); setShowCountryPicker(false); }}
                    >
                      <Text style={[styles.categoryOptionText, formData.origin_country_id === cnt.id && styles.categoryOptionTextActive]}>
                        {cnt.name}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Pricing</Text>
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Selling Option <Text style={styles.required}>*</Text></Text>
              <SellingModePicker value={sellingMode} onChange={setSellingMode} />
            </View>

            {sellsRetail && (
              <View style={styles.row}>
                <View style={[styles.fieldGroup, { flex: 1, marginRight: 8 }]}>
                  <Text style={styles.label}>Retail Price (USD) <Text style={styles.required}>*</Text></Text>
                  <TextInput
                    style={[styles.input, errors.b2c_price && styles.inputError]}
                    placeholder="0.00"
                    placeholderTextColor="#94A3B8"
                    value={formData.b2c_price}
                    onChangeText={(t) => updateField('b2c_price', t)}
                    keyboardType="decimal-pad"
                  />
                  {errors.b2c_price && <FieldError text={errors.b2c_price} />}
                </View>
                <View style={[styles.fieldGroup, { flex: 1, marginLeft: 8 }]}>
                  <Text style={styles.label}>Retail Minimum Qty</Text>
                  <TextInput
                    style={[styles.input, errors.b2c_moq && styles.inputError]}
                    placeholder="1"
                    placeholderTextColor="#94A3B8"
                    value={formData.b2c_moq}
                    onChangeText={(t) => updateField('b2c_moq', t)}
                    keyboardType="number-pad"
                  />
                  {errors.b2c_moq && <FieldError text={errors.b2c_moq} />}
                </View>
              </View>
            )}

            {sellsWholesale && (
              <>
                <View style={styles.row}>
                  <View style={[styles.fieldGroup, { flex: 1, marginRight: 8 }]}>
                    <Text style={styles.label}>Wholesale Price (USD) <Text style={styles.required}>*</Text></Text>
                    <TextInput
                      style={[styles.input, errors.b2b_price && styles.inputError]}
                      placeholder="0.00"
                      placeholderTextColor="#94A3B8"
                      value={formData.b2b_price}
                      onChangeText={(t) => updateField('b2b_price', t)}
                      keyboardType="decimal-pad"
                    />
                    {errors.b2b_price && <FieldError text={errors.b2b_price} />}
                  </View>
                  <View style={[styles.fieldGroup, { flex: 1, marginLeft: 8 }]}>
                    <Text style={styles.label}>Wholesale Minimum Qty</Text>
                    <TextInput
                      style={[styles.input, errors.moq && styles.inputError]}
                      placeholder="1"
                      placeholderTextColor="#94A3B8"
                      value={formData.moq}
                      onChangeText={(t) => updateField('moq', t)}
                      keyboardType="number-pad"
                    />
                    {errors.moq && <FieldError text={errors.moq} />}
                  </View>
                </View>
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Wholesale Price Levels</Text>
                  <Text style={styles.labelSub}>
                    Lower prices for larger orders. The price of the level reached applies to the whole quantity.
                  </Text>
                  <TierEditor tiers={tiers} onChange={setTiers} />
                </View>
              </>
            )}

            <View style={[styles.fieldGroup, { marginTop: 14 }]}>
              <Text style={styles.label}>Shipping Cost (USD)</Text>
              <Text style={styles.labelSub}>Flat shipping fee for this product</Text>
              <TextInput
                style={[styles.input, errors.shipping_cost && styles.inputError]}
                placeholder="0.00"
                placeholderTextColor="#94A3B8"
                value={formData.shipping_cost}
                onChangeText={(t) => updateField('shipping_cost', t)}
                keyboardType="decimal-pad"
              />
              {errors.shipping_cost && <FieldError text={errors.shipping_cost} />}
            </View>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Inventory</Text>
            <View style={styles.row}>
              <View style={[styles.fieldGroup, { flex: 1, marginRight: 8 }]}>
                <Text style={styles.label}>
                  {variantsOn ? 'Stock Qty (total of variations)' : <>Stock Qty <Text style={styles.required}>*</Text></>}
                </Text>
                <TextInput
                  style={[styles.input, errors.stock_quantity && styles.inputError, variantsOn && { opacity: 0.6 }]}
                  placeholder="0"
                  placeholderTextColor="#94A3B8"
                  value={variantsOn ? String(variantStockTotal) : formData.stock_quantity}
                  onChangeText={(t) => updateField('stock_quantity', t)}
                  keyboardType="number-pad"
                  editable={!variantsOn}
                />
                {errors.stock_quantity && <FieldError text={errors.stock_quantity} />}
              </View>
              <View style={[styles.fieldGroup, { flex: 1, marginLeft: 8 }]}>
                <Text style={styles.label}>SKU</Text>
                <TextInput
                  style={styles.input}
                  placeholder="SKU-001"
                  placeholderTextColor="#94A3B8"
                  value={formData.sku}
                  onChangeText={(t) => updateField('sku', t)}
                />
              </View>
            </View>
          </View>

          {/* Product Variants (Colours & Sizes) */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Product Variations</Text>
            <Text style={styles.labelSub}>Name each option as you like (Colour, Pattern, Model…) and add your own values</Text>

            {/* Colours */}
            <View style={[styles.fieldGroup, { marginTop: 12 }]}>
              <OptionNameField
                title="Option 1"
                value={optionLabels.color}
                onChange={(color) => setOptionLabels((prev) => ({ ...prev, color }))}
                placeholder="Option name (e.g. Colour, Pattern, Model)"
              />

              {/* Quick Presets */}
              <View style={[styles.presetsRow, !firstIsColour && { display: 'none' }]}>
                {PRESET_COLORS.map((col) => {
                  const active = colors.includes(col.name);
                  return (
                    <TouchableOpacity
                      key={col.name}
                      style={[styles.presetChip, active && styles.presetChipActive]}
                      onPress={() => toggleColor(col.name)}
                    >
                      <View
                        style={[
                          styles.colorDot,
                          { backgroundColor: col.hex },
                          col.border && styles.colorDotBorder,
                        ]}
                      />
                      <Text style={[styles.presetChipText, active && styles.presetChipTextActive]}>
                        {col.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Custom Color Input */}
              <View style={styles.customInputRow}>
                <TextInput
                  style={[styles.input, { flex: 1, height: 44 }]}
                  placeholder={firstIsColour ? 'Your own colour (e.g. Lavender, Rose Gold)' : `Add a value for ${firstLabel}`}
                  placeholderTextColor="#94A3B8"
                  value={customColor}
                  onChangeText={setCustomColor}
                  onSubmitEditing={handleAddCustomColor}
                />
                <TouchableOpacity style={styles.addVariantBtn} onPress={handleAddCustomColor}>
                  <Plus size={16} color="#FFF" />
                  <Text style={styles.addVariantBtnText}>Add</Text>
                </TouchableOpacity>
              </View>

              {/* Selected Colors */}
              {colors.length > 0 && (
                <View style={styles.selectedVariantsContainer}>
                  <Text style={styles.selectedLabel}>Selected ({colors.length}):</Text>
                  <View style={styles.selectedTagsRow}>
                    {colors.map((c) => (
                      <View key={c} style={styles.selectedTag}>
                        <Text style={styles.selectedTagText}>{c}</Text>
                        <TouchableOpacity onPress={() => removeColor(c)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                          <X size={14} color="#1D4ED8" />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              )}
            </View>

            {/* Divider */}
            <View style={styles.variantDivider} />

            {/* Sizes */}
            <View style={[styles.fieldGroup, { marginTop: 8 }]}>
              <OptionNameField
                title="Option 2 (optional)"
                value={optionLabels.size}
                onChange={(size) => setOptionLabels((prev) => ({ ...prev, size }))}
                placeholder="Option name (e.g. Size, Capacity, Material)"
              />

              {/* Standard Sizes Presets */}
              <View style={[styles.presetsRow, !secondIsSize && { display: 'none' }]}>
                {PRESET_SIZES.map((sz) => {
                  const active = sizes.includes(sz);
                  return (
                    <TouchableOpacity
                      key={sz}
                      style={[styles.presetChip, active && styles.presetChipActive]}
                      onPress={() => toggleSize(sz)}
                    >
                      <Text style={[styles.presetChipText, active && styles.presetChipTextActive]}>
                        {sz}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Shoe Sizes Presets */}
              <View style={[styles.presetsRow, { marginTop: 6 }]}>
                <Text style={[styles.labelSub, { alignSelf: 'center', marginRight: 4, marginBottom: 0 }]}>Shoes:</Text>
                {PRESET_SHOE_SIZES.map((sz) => {
                  const active = sizes.includes(sz);
                  return (
                    <TouchableOpacity
                      key={sz}
                      style={[styles.presetChipSmall, active && styles.presetChipActive]}
                      onPress={() => toggleSize(sz)}
                    >
                      <Text style={[styles.presetChipTextSmall, active && styles.presetChipTextActive]}>
                        {sz}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Custom Size Input */}
              <View style={styles.customInputRow}>
                <TextInput
                  style={[styles.input, { flex: 1, height: 44 }]}
                  placeholder={secondIsSize ? 'Your own size (e.g. One Size, 32x30, 250ml)' : `Add a value for ${secondLabel}`}
                  placeholderTextColor="#94A3B8"
                  value={customSize}
                  onChangeText={setCustomSize}
                  onSubmitEditing={handleAddCustomSize}
                />
                <TouchableOpacity style={styles.addVariantBtn} onPress={handleAddCustomSize}>
                  <Plus size={16} color="#FFF" />
                  <Text style={styles.addVariantBtnText}>Add</Text>
                </TouchableOpacity>
              </View>

              {/* Selected Sizes */}
              {sizes.length > 0 && (
                <View style={styles.selectedVariantsContainer}>
                  <Text style={styles.selectedLabel}>Selected ({sizes.length}):</Text>
                  <View style={styles.selectedTagsRow}>
                    {sizes.map((s) => (
                      <View key={s} style={styles.selectedTag}>
                        <Text style={styles.selectedTagText}>{s}</Text>
                        <TouchableOpacity onPress={() => removeSize(s)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                          <X size={14} color="#1D4ED8" />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              )}
            </View>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Variations: Stock, SKU & Prices</Text>
            <VariantEditor
              enabled={trackVariants}
              onToggle={setTrackVariants}
              canEnable={hasOptions}
              variants={variantRows}
              onChange={updateVariantRows}
              showRetail={sellsRetail}
              showWholesale={sellsWholesale}
              onPickImage={pickVariantImage}
            />
          </View>

          <View style={styles.section}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>Product Images ({images.length})</Text>
              <Text style={{ fontSize: 12, color: '#64748B' }}>Multiple photos for colors/sizes</Text>
            </View>

            {images.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }}>
                <View style={{ flexDirection: 'row', gap: 10, paddingVertical: 4 }}>
                  {images.map((img, idx) => (
                    <View
                      key={img.url + idx}
                      style={{
                        width: 110,
                        borderRadius: 14,
                        borderWidth: 2,
                        borderColor: img.is_primary ? '#0066CC' : '#E2E8F0',
                        backgroundColor: '#F8FAFC',
                        overflow: 'hidden',
                        position: 'relative',
                      }}
                    >
                      <Image source={{ uri: img.url }} style={{ width: 110, height: 110 }} resizeMode="cover" />
                      {img.is_primary ? (
                        <View style={{ position: 'absolute', top: 6, left: 6, backgroundColor: '#0066CC', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                          <Text style={{ color: '#FFF', fontSize: 10, fontWeight: '800' }}>COVER</Text>
                        </View>
                      ) : (
                        <TouchableOpacity
                          onPress={() => setPrimaryImage(idx)}
                          style={{ position: 'absolute', bottom: 6, left: 6, right: 6, backgroundColor: 'rgba(0,0,0,0.7)', paddingVertical: 3, borderRadius: 6, alignItems: 'center' }}
                        >
                          <Text style={{ color: '#FFF', fontSize: 10, fontWeight: '700' }}>Set Cover</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => removeImage(idx)}
                        style={{ position: 'absolute', top: 6, right: 6, backgroundColor: 'rgba(239,68,68,0.9)', width: 22, height: 22, borderRadius: 11, justifyContent: 'center', alignItems: 'center' }}
                      >
                        <Trash2 size={12} color="#FFF" />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              </ScrollView>
            )}

            <View style={styles.fieldGroup}>
              <TouchableOpacity 
                style={[styles.uploadBtn, uploadingImage && styles.submitBtnDisabled]} 
                onPress={pickImages}
                disabled={uploadingImage}
              >
                {uploadingImage ? (
                  <ActivityIndicator color="#1D4ED8" size="small" />
                ) : (
                  <>
                    <UploadCloud size={20} color="#1D4ED8" />
                    <Text style={styles.uploadBtnText}>
                      {images.length === 0 ? 'Upload Photos from Gallery' : '+ Add More Photos'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              <Text style={{ textAlign: 'center', fontSize: 12, color: '#64748B', marginTop: -2, marginBottom: 8 }}>
                Select multiple photos to show all color and size variants
              </Text>
              
              <View style={styles.dividerContainer}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>OR ADD BY URL</Text>
                <View style={styles.dividerLine} />
              </View>

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  placeholder="Paste image URL (https://...)"
                  placeholderTextColor="#94A3B8"
                  value={customImageUrl}
                  onChangeText={setCustomImageUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TouchableOpacity
                  style={[styles.addVariantBtn, !customImageUrl.trim() && { opacity: 0.5 }]}
                  onPress={addImageUrl}
                  disabled={!customImageUrl.trim()}
                >
                  <Plus size={16} color="#FFF" />
                  <Text style={styles.addVariantBtnText}>Add</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.submitBtn, loading && styles.submitBtnDisabled]}
            onPress={handleSubmit}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <>
                <Plus size={20} color="#FFF" />
                <Text style={styles.submitBtnText}>Add Product</Text>
              </>
            )}
          </TouchableOpacity>

          <View style={{ height: 32 }} />
        </View>
      </ScrollView>

      {/* Add Category Modal */}
      <Modal visible={showAddCategoryModal} transparent animationType="slide">
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add New Category</Text>
              <TouchableOpacity onPress={() => setShowAddCategoryModal(false)}>
                <X size={24} color={Colors.text.primary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.label}>Category Name</Text>
            <TextInput 
              style={styles.input} 
              value={newCategoryName} 
              onChangeText={setNewCategoryName} 
              placeholder="e.g. Electronics" 
            />
            <TouchableOpacity style={styles.modalSaveBtn} onPress={handleAddCategory} disabled={addingCategory}>
              {addingCategory ? <ActivityIndicator color="#FFF" /> : <Text style={styles.modalSaveBtnText}>Save Category</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function FieldError({ text }: { text: string }) {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);
  return (
    <View style={styles.fieldError}>
      <AlertCircle size={13} color="#EF4444" />
      <Text style={styles.fieldErrorText}>{text}</Text>
    </View>
  );
}

const createStyles = (Colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background.primary },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  loadingText: { fontSize: 14, color: '#64748B' },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: 60, paddingBottom: 16,
    backgroundColor: Colors.background.secondary, borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  backBtn: {
    width: 40, height: 40, borderRadius: 12, backgroundColor: Colors.background.primary,
    justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: Colors.border.medium,
  },
  headerTitle: { fontSize: 18, fontWeight: '700', color: Colors.text.primary },
  errorContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12, padding: 32 },
  errorTitle: { fontSize: 18, fontWeight: '700', color: Colors.text.primary },
  errorSub: { fontSize: 14, color: '#64748B', textAlign: 'center' },
  retryBtn: { backgroundColor: '#1D4ED8', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 12, marginTop: 8 },
  retryBtnText: { color: '#FFF', fontWeight: '700', fontSize: 15 },
  content: { flex: 1 },
  form: { padding: 20 },
  section: {
    backgroundColor: Colors.background.secondary, borderRadius: 16, padding: 16, marginBottom: 16,
    borderWidth: 1, borderColor: '#F1F5F9',
  },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: Colors.text.tertiary, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 14 },
  fieldGroup: { marginBottom: 14 },
  row: { flexDirection: 'row' },
  label: { fontSize: 13, fontWeight: '700', color: Colors.text.primary, marginBottom: 6 },
  labelSub: { fontSize: 11, color: Colors.text.tertiary, marginBottom: 6, marginTop: -4 },
  required: { color: Colors.error },
  input: {
    backgroundColor: Colors.background.primary, borderWidth: 1.5, borderColor: Colors.border.medium,
    borderRadius: 10, paddingVertical: 11, paddingHorizontal: 13,
    fontSize: 14, color: Colors.text.primary,
  },
  inputError: { borderColor: '#EF4444', backgroundColor: '#FEF2F2' },
  textArea: { height: 90, textAlignVertical: 'top' },
  selectBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: Colors.background.primary, borderWidth: 1.5, borderColor: Colors.border.medium,
    borderRadius: 10, paddingVertical: 11, paddingHorizontal: 13,
  },
  selectBtnText: { fontSize: 14, color: Colors.text.primary, fontWeight: '500' },
  placeholderText: { color: Colors.text.tertiary, fontWeight: '400' },
  categoryDropdown: {
    marginTop: 6, backgroundColor: Colors.background.secondary, borderRadius: 10,
    borderWidth: 1, borderColor: Colors.border.medium, overflow: 'hidden',
  },
  categoryOption: { paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#F8FAFC' },
  categoryOptionActive: { backgroundColor: '#EFF6FF' },
  categoryOptionText: { fontSize: 14, color: Colors.text.primary },
  categoryOptionTextActive: { color: '#1D4ED8', fontWeight: '700' },
  fieldError: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 5 },
  fieldErrorText: { fontSize: 12, color: Colors.error, flex: 1 },
  submitBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#1D4ED8', padding: 16, borderRadius: 14, gap: 8, marginTop: 4,
  },
  submitBtnDisabled: { opacity: 0.6 },
  submitBtnText: { fontSize: 16, fontWeight: '700', color: '#FFF' },
  uploadBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#EFF6FF', padding: 14, borderRadius: 10, gap: 8,
    borderWidth: 1, borderColor: '#BFDBFE', borderStyle: 'dashed',
    marginBottom: 8,
  },
  uploadBtnText: { fontSize: 14, fontWeight: '600', color: '#1D4ED8' },
  dividerContainer: { flexDirection: 'row', alignItems: 'center', marginVertical: 12 },
  dividerLine: { flex: 1, height: 1, backgroundColor: '#E2E8F0' },
  dividerText: { marginHorizontal: 10, fontSize: 12, color: '#94A3B8', fontWeight: '600' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalContent: { backgroundColor: Colors.background.primary, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 20, fontWeight: '800', color: Colors.text.primary },
  modalSaveBtn: { backgroundColor: '#1D4ED8', height: 52, borderRadius: 16, justifyContent: 'center', alignItems: 'center', marginTop: 24, marginBottom: 20 },
  modalSaveBtnText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  presetsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 4 },
  presetChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: Colors.background.primary,
    borderWidth: 1, borderColor: Colors.border.medium,
    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6,
  },
  presetChipActive: {
    backgroundColor: Colors.secondary + '15',
    borderColor: Colors.secondary,
    borderWidth: 1.5,
  },
  presetChipText: { fontSize: 12, fontWeight: '600', color: Colors.text.secondary },
  presetChipTextActive: { color: Colors.secondary, fontWeight: '700' },
  presetChipSmall: {
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.background.primary,
    borderWidth: 1, borderColor: Colors.border.medium,
    borderRadius: 6, minWidth: 32, paddingHorizontal: 6, paddingVertical: 4,
  },
  presetChipTextSmall: { fontSize: 11, fontWeight: '600', color: Colors.text.secondary },
  colorDot: { width: 12, height: 12, borderRadius: 6 },
  colorDotBorder: { borderWidth: 1, borderColor: '#CBD5E1' },
  customInputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  addVariantBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: Colors.secondary,
    borderRadius: 10, paddingHorizontal: 14, height: 44,
  },
  addVariantBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  selectedVariantsContainer: { marginTop: 8 },
  selectedLabel: { fontSize: 11, fontWeight: '700', color: Colors.text.tertiary, marginBottom: 4 },
  selectedTagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  selectedTag: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: Colors.secondary + '18',
    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5,
  },
  selectedTagText: { fontSize: 13, fontWeight: '700', color: Colors.secondary },
  variantDivider: { height: 1, backgroundColor: Colors.border.light, marginVertical: 14 },
});
