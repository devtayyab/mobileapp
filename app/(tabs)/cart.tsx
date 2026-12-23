import { useState, useCallback, useMemo } from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  ActivityIndicator, Image, Alert, Platform
} from 'react-native';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { supabase } from '@/lib/supabase';
import { router, useFocusEffect } from 'expo-router';
import { Trash2, Plus, Minus, ShoppingBag, ArrowRight } from 'lucide-react-native';
import { useCurrency } from '@/contexts/CurrencyContext';
import { useTheme } from '@/contexts/ThemeContext';
import type { Palette } from '@/constants/Colors';
import { purchaseTerms, type PriceTier, type PricedVariant } from '@/lib/pricing';

type CartItem = {
  id: string;
  product_id: string;
  /** The chosen variation, when the product has variations. */
  variant_id: string | null;
  quantity: number;
  product_variants: PricedVariant | null;
  products: {
    id: string;
    name: string;
    /** Empty on a wholesale-only product. */
    b2c_price: number | null;
    b2b_price: number | null;
    selling_mode: string | null;
    moq: number | null;
    b2c_moq: number | null;
    currency: string;
    stock_quantity: number;
    product_images: Array<{ image_url: string; is_primary: boolean }>;
  };
};

export default function CartScreen() {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);
  const { user, profile } = useAuth();
  const { t, language } = useLanguage();
  const { formatPrice } = useCurrency();
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  // Wholesale price levels of the products in the cart.
  const [tiers, setTiers] = useState<Array<PriceTier & { product_id: string }>>([]);
  const [loading, setLoading] = useState(true);

  // Reload every time the tab is opened, so items added from a product page
  // (or bought at checkout) are never shown stale.
  useFocusEffect(
    useCallback(() => {
      if (user) fetchCart();
      else setLoading(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id])
  );

  const fetchCart = async () => {
    setLoading(true);
    try {
      if (!user?.id) return;
      
      const { data: items, error } = await supabase
        .from('cart_items')
        .select(`
          id, product_id, variant_id, quantity,
          product_variants(id, name, options, sku, stock_quantity, b2c_price, b2b_price, image_url, is_active),
          products(id, name, b2c_price, b2b_price, selling_mode, moq, b2c_moq, currency, stock_quantity,
            product_images(image_url, is_primary, display_order))
        `)
        .eq('user_id', user.id);
      if (error) throw error;
      // A product this account may no longer see comes back without its details.
      const rows = ((items ?? []) as any[]).filter((row) => row.products) as CartItem[];
      const productIds = Array.from(new Set(rows.map((row) => row.product_id)));
      if (productIds.length > 0) {
        const { data: tierRows } = await supabase
          .from('product_price_tiers')
          .select('product_id, variant_id, min_quantity, unit_price')
          .in('product_id', productIds);
        setTiers(((tierRows ?? []) as any[]).map((tier) => ({
          product_id: tier.product_id,
          variant_id: tier.variant_id,
          min_quantity: Number(tier.min_quantity),
          unit_price: Number(tier.unit_price),
        })));
      } else {
        setTiers([]);
      }
      setCartItems(rows);
    } catch (error) {
      console.error('Error fetching cart:', error);
    } finally {
      setLoading(false);
    }
  };

  // Minimums and price levels count ALL variations of a product together.
  const productTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const item of cartItems) {
      totals[item.product_id] = (totals[item.product_id] || 0) + item.quantity;
    }
    return totals;
  }, [cartItems]);

  /** Mirrors the server rule (lib/pricing.ts); checkout has the final word. */
  const getTerms = (item: CartItem) =>
    purchaseTerms(
      item.products,
      tiers.filter((tier) => tier.product_id === item.product_id),
      profile?.role === 'b2b',
      productTotals[item.product_id] || item.quantity,
      item.product_variants
    );

  const getPrice = (item: CartItem) => getTerms(item).unitPrice ?? 0;

  const getStock = (item: CartItem) =>
    item.variant_id ? (item.product_variants?.stock_quantity ?? 0) : item.products.stock_quantity;

  /** Why this row cannot be ordered as it stands, or null. */
  const getProblem = (item: CartItem): string | null => {
    const terms = getTerms(item);
    if (!terms.purchasable) return terms.reason || 'Not available for your account';
    if (item.variant_id && (!item.product_variants || item.product_variants.is_active === false)) {
      return 'This option is no longer available';
    }
    const total = productTotals[item.product_id] || item.quantity;
    if (total < terms.minQuantity) {
      return `Minimum order is ${terms.minQuantity} units${item.variant_id ? ' in total across options' : ''}`;
    }
    if (item.quantity > getStock(item)) return `Only ${getStock(item)} available`;
    return null;
  };

  const hasProblems = cartItems.some((item) => getProblem(item) !== null);

  const getProductImage = (item: CartItem) => {
    // The picture of the chosen variation, when it has one.
    if (item.product_variants?.image_url) return item.product_variants.image_url;
    const primary = item.products.product_images?.find(img => img.is_primary);
    return primary?.image_url || item.products.product_images?.[0]?.image_url;
  };

  const updateQuantity = async (itemId: string, newQty: number, maxStock: number) => {
    if (newQty < 1) return;
    if (newQty > maxStock) {
      Alert.alert('Stock Limit', `Only ${maxStock} units available`);
      return;
    }
    const { error } = await supabase.from('cart_items').update({ quantity: newQty }).eq('id', itemId);
    if (!error) setCartItems(cartItems.map(i => i.id === itemId ? { ...i, quantity: newQty } : i));
  };

  const removeItem = async (itemId: string) => {
    const { error } = await supabase.from('cart_items').delete().eq('id', itemId);
    if (!error) setCartItems(prev => prev.filter(i => i.id !== itemId));
  };

  const calculateTotal = () =>
    cartItems.reduce((sum, item) => sum + getPrice(item) * item.quantity, 0);

  const renderCartItem = ({ item }: { item: CartItem }) => {
    const imageUrl = getProductImage(item);
    const price = getPrice(item);
    const terms = getTerms(item);
    const problem = getProblem(item);
    const stock = getStock(item);

    return (
      <View style={[styles.cartItem, language.rtl && { flexDirection: 'row-reverse' }]}>
        <View style={styles.imageWrap}>
          {imageUrl ? (
            <Image source={{ uri: imageUrl }} style={styles.itemImage} resizeMode="cover" />
          ) : (
            <View style={styles.imagePlaceholder}>
              <ShoppingBag size={22} color="#CBD5E1" />
            </View>
          )}
        </View>
        <View style={[styles.itemDetails, language.rtl && { alignItems: 'flex-end' }]}>
          <Text style={[styles.itemName, language.rtl && { textAlign: 'right' }]} numberOfLines={2}>{item.products.name}</Text>
          {item.product_variants?.name ? (
            <Text style={styles.itemVariant}>{item.product_variants.name}</Text>
          ) : null}
          <Text style={styles.itemPrice}>
            {terms.purchasable ? formatPrice(price) : '—'}
            {terms.purchasable && terms.isWholesale ? <Text style={styles.itemPriceNote}>  {t.wholesalePrice}</Text> : null}
          </Text>
          {problem ? <Text style={styles.itemProblem}>{problem}</Text> : null}
          <Text style={styles.itemSubtotal}>{t.subtotal}: {formatPrice(price * item.quantity)}</Text>
          <View style={[styles.qtyRow, language.rtl && { flexDirection: 'row-reverse' }]}>
            <TouchableOpacity
              style={styles.qtyBtn}
              onPress={() => updateQuantity(item.id, item.quantity - 1, Math.max(stock, item.quantity))}
            >
              <Minus size={14} color="#374151" />
            </TouchableOpacity>
            <View style={styles.qtyNumWrap}>
              <Text style={styles.qtyNum}>{item.quantity}</Text>
            </View>
            <TouchableOpacity
              style={styles.qtyBtn}
              onPress={() => updateQuantity(item.id, item.quantity + 1, stock)}
            >
              <Plus size={14} color="#374151" />
            </TouchableOpacity>
          </View>
        </View>
        <TouchableOpacity style={styles.deleteBtn} onPress={() => removeItem(item.id)}>
          <Trash2 size={18} color="#EF4444" />
        </TouchableOpacity>
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#1D4ED8" />
      </View>
    );
  }

  if (!user) {
    return (
      <View style={[styles.container, language.rtl && { direction: 'rtl' }]}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>{t.myCart}</Text>
        </View>
        <View style={styles.emptyContainer}>
          <View style={styles.emptyIconWrap}>
            <ShoppingBag size={48} color="#1D4ED8" />
          </View>
          <Text style={styles.emptyTitle}>{t.signInToViewCart}</Text>
          <Text style={styles.emptySub}>{t.loginToAddItems}</Text>
          <TouchableOpacity style={[styles.signInBtn, language.rtl && { flexDirection: 'row-reverse' }]} onPress={() => router.push('/(auth)/login')}>
            <Text style={styles.signInBtnText}>{t.signIn}</Text>
            <ArrowRight size={18} color="#FFF" style={language.rtl && { transform: [{ rotate: '180deg' }] }} />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, language.rtl && { direction: 'rtl' }]}>
      <View style={[styles.header, language.rtl && { flexDirection: 'row-reverse' }]}>
        <Text style={styles.headerTitle}>{t.myCart}</Text>
        {cartItems.length > 0 && (
          <View style={styles.countBadge}>
            <Text style={styles.countBadgeText}>{cartItems.length}</Text>
          </View>
        )}
      </View>

      {cartItems.length > 0 ? (
        <>
          <FlatList
            data={cartItems}
            renderItem={renderCartItem}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContainer}
            showsVerticalScrollIndicator={false}
          />
          <View style={styles.footer}>
            <View style={[styles.summaryRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.summaryLabel}>{t.subtotalCount.replace('{count}', cartItems.length.toString())}</Text>
              <Text style={styles.summaryValue}>{formatPrice(calculateTotal())}</Text>
            </View>
            <View style={[styles.totalRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.totalLabel}>{t.total}</Text>
              <Text style={styles.totalAmount}>{formatPrice(calculateTotal())}</Text>
            </View>
            {hasProblems && (
              <Text style={styles.itemProblem}>Please fix the highlighted items before checkout.</Text>
            )}
            <TouchableOpacity
              style={[styles.checkoutBtn, hasProblems && { opacity: 0.5 }, language.rtl && { flexDirection: 'row-reverse' }]}
              onPress={() => router.push('/checkout')}
              disabled={hasProblems}
            >
              <Text style={styles.checkoutBtnText}>{t.proceedToCheckout}</Text>
              <ArrowRight size={18} color="#FFF" style={language.rtl && { transform: [{ rotate: '180deg' }] }} />
            </TouchableOpacity>
          </View>
        </>
      ) : (
        <View style={styles.emptyContainer}>
          <View style={styles.emptyIconWrap}>
            <ShoppingBag size={48} color="#1D4ED8" />
          </View>
          <Text style={styles.emptyTitle}>{t.yourCartIsEmpty}</Text>
          <Text style={styles.emptySub}>{t.startAddingItems}</Text>
          <TouchableOpacity style={[styles.signInBtn, language.rtl && { flexDirection: 'row-reverse' }]} onPress={() => router.push('/(tabs)/shop')}>
            <Text style={styles.signInBtnText}>{t.browseShop}</Text>
            <ArrowRight size={18} color="#FFF" style={language.rtl && { transform: [{ rotate: '180deg' }] }} />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const createStyles = (Colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background.primary },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: Colors.background.primary },
  header: {
    backgroundColor: Colors.background.secondary,
    paddingTop: Platform.OS === 'web' ? 16 : 55,
    paddingBottom: 20,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border.medium,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerTitle: { fontSize: 28, fontWeight: '800', color: Colors.text.primary, letterSpacing: -0.5 },
  countBadge: {
    backgroundColor: Colors.secondary, borderRadius: 12,
    paddingHorizontal: 10, paddingVertical: 3,
  },
  countBadgeText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  listContainer: { padding: 20, gap: 14, paddingBottom: 8 },
  cartItem: {
    flexDirection: 'row',
    backgroundColor: Colors.background.secondary,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: Colors.border.medium,
    gap: 12,
  },
  imageWrap: { borderRadius: 12, overflow: 'hidden' },
  itemImage: { width: 88, height: 88, borderRadius: 12 },
  imagePlaceholder: {
    width: 88, height: 88, backgroundColor: Colors.background.primary,
    borderRadius: 12, justifyContent: 'center', alignItems: 'center',
  },
  itemDetails: { flex: 1, justifyContent: 'space-between' },
  itemName: { fontSize: 14, fontWeight: '600', color: Colors.text.primary, lineHeight: 20 },
  itemPrice: { fontSize: 17, fontWeight: '800', color: Colors.secondary },
  itemPriceNote: { fontSize: 11, fontWeight: '700', color: Colors.text.tertiary },
  itemVariant: { fontSize: 12, fontWeight: '600', color: Colors.text.secondary },
  itemProblem: { fontSize: 12, fontWeight: '600', color: '#B45309' },
  itemSubtotal: { fontSize: 12, color: Colors.text.tertiary },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  qtyBtn: {
    width: 30, height: 30, borderRadius: 8,
    backgroundColor: Colors.background.primary, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: Colors.border.medium,
  },
  qtyNumWrap: {
    minWidth: 32, height: 30, justifyContent: 'center', alignItems: 'center',
    backgroundColor: Colors.background.primary, borderRadius: 8, borderWidth: 1, borderColor: Colors.border.medium,
    paddingHorizontal: 8,
  },
  qtyNum: { fontSize: 15, fontWeight: '700', color: Colors.text.primary },
  deleteBtn: {
    justifyContent: 'flex-start', paddingTop: 2,
  },
  footer: {
    backgroundColor: Colors.background.secondary,
    padding: 20,
    paddingBottom: 34,
    borderTopWidth: 1,
    borderTopColor: Colors.border.medium,
    gap: 10,
  },
  summaryRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  summaryLabel: { fontSize: 14, color: Colors.text.tertiary },
  summaryValue: { fontSize: 14, fontWeight: '600', color: Colors.text.primary },
  totalRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border.medium,
  },
  totalLabel: { fontSize: 17, fontWeight: '700', color: Colors.text.primary },
  totalAmount: { fontSize: 24, fontWeight: '800', color: Colors.text.primary },
  checkoutBtn: {
    backgroundColor: Colors.secondary,
    paddingVertical: 16,
    borderRadius: 14,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  checkoutBtnText: { color: '#FFF', fontSize: 17, fontWeight: '700' },
  emptyContainer: {
    flex: 1, justifyContent: 'center', alignItems: 'center',
    paddingHorizontal: 40, gap: 12, backgroundColor: Colors.background.primary,
  },
  emptyIconWrap: {
    width: 90, height: 90, borderRadius: 45,
    backgroundColor: Colors.background.secondary, justifyContent: 'center', alignItems: 'center',
    marginBottom: 8, borderWidth: 1, borderColor: Colors.border.medium,
  },
  emptyTitle: { fontSize: 20, fontWeight: '700', color: Colors.text.primary },
  emptySub: { fontSize: 14, color: Colors.text.tertiary, textAlign: 'center', lineHeight: 20 },
  signInBtn: {
    backgroundColor: Colors.secondary, paddingHorizontal: 32,
    paddingVertical: 14, borderRadius: 14,
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8,
  },
  signInBtnText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
});

