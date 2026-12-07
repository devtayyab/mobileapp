import { useState, useEffect, useMemo } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput, ActivityIndicator, Alert, Platform, Modal, FlatList
} from 'react-native';
import { router } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { supabase } from '@/lib/supabase';
import {
  ArrowLeft, MapPin, CreditCard, CheckCircle, Package, ArrowRight, ChevronDown, Globe, X
} from 'lucide-react-native';
import { useStripe } from '@/hooks/useStripe';
import { supplierShipsTo, type SupplierShippingScope } from '@/constants/ShippingRegions';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type CartItem = {
  id: string;
  product_id: string;
  quantity: number;
  products: {
    id: string;
    name: string;
    b2c_price: number;
    b2b_price: number | null;
    currency: string;
    supplier_id: string;
    shipping_cost: number;
    suppliers?: {
      id: string;
      business_name: string;
      user_id: string | null;
    };
  };
};

type Address = {
  street: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
};

type Country = {
  id: string;
  name: string;
  code: string;
  vat_percentage: number;
  vat_type: string;
};

type ShippingRate = {
  supplier_id: string;
  shipping_charge: number;
  delivery_time_days: number | null;
};

type SupplierRateMap = Record<string, { charge: number; deliveryDays: number | null }>;

function PaymentBrandBadges() {
  return (
    <View style={styles.brandLogosRow}>
      {/* Visa */}
      <View style={[styles.brandBadge, { backgroundColor: '#0A2540' }]}>
        <Text style={[styles.brandBadgeText, { color: '#FFF', fontStyle: 'italic', fontWeight: '900' }]}>VISA</Text>
      </View>
      {/* Mastercard */}
      <View style={[styles.brandBadge, { backgroundColor: '#252525' }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#EB001B', marginRight: -3 }} />
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#F79E1B' }} />
        </View>
      </View>
      {/* Amex */}
      <View style={[styles.brandBadge, { backgroundColor: '#006FCF' }]}>
        <Text style={[styles.brandBadgeText, { color: '#FFF', fontWeight: '800', fontSize: 9 }]}>AMEX</Text>
      </View>
      {/* Stripe */}
      <View style={[styles.brandBadge, { backgroundColor: '#635BFF' }]}>
        <Text style={[styles.brandBadgeText, { color: '#FFF', fontWeight: '800', fontSize: 10 }]}>stripe</Text>
      </View>
      {/* Apple Pay */}
      <View style={[styles.brandBadge, { backgroundColor: '#000000' }]}>
        <Text style={[styles.brandBadgeText, { color: '#FFF', fontWeight: '700', fontSize: 10 }]}>Pay</Text>
      </View>
      {/* Google Pay */}
      <View style={[styles.brandBadge, { backgroundColor: '#FFFFFF', borderColor: '#CBD5E1', borderWidth: 1 }]}>
        <Text style={[styles.brandBadgeText, { color: '#3C4043', fontWeight: '700', fontSize: 10 }]}>GPay</Text>
      </View>
    </View>
  );
}

export default function CheckoutScreen() {
  const insets = useSafeAreaInsets();
  const { user, profile } = useAuth();
  const { t, language } = useLanguage();
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [placing, setPlacing] = useState(false);
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [placedOrderNumber, setPlacedOrderNumber] = useState('');
  const [placedTotal, setPlacedTotal] = useState(0);
  const [address, setAddress] = useState<Address>({
    street: '', city: '', state: '', zipCode: '', country: '',
  });
  const [paymentMethod, setPaymentMethod] = useState('card');
  const [errors, setErrors] = useState<Partial<Address>>({});
  
  // New State for Shipping & VAT
  const [countries, setCountries] = useState<Country[]>([]);
  const [selectedCountry, setSelectedCountry] = useState<Country | null>(null);
  const [countryModalVisible, setCountryModalVisible] = useState(false);
  const [supplierRates, setSupplierRates] = useState<SupplierRateMap>({});
  const [calculatingRates, setCalculatingRates] = useState(false);
  // Per supplier: worldwide, or the list of countries they ship to.
  const [supplierScopes, setSupplierScopes] = useState<Record<string, SupplierShippingScope>>({});
  const { initPaymentSheet, presentPaymentSheet } = useStripe();

  useEffect(() => {
    if (user) {
      loadCheckoutData();
      loadCountries();
    }
  }, [user]);

  const loadCountries = async () => {
    const { data } = await supabase.from('countries').select('*').eq('is_active', true).order('name');
    if (data) setCountries(data);
  };

  const loadCheckoutData = async () => {
    try {
      if (!user?.id) return;

      const { data: items, error } = await supabase
        .from('cart_items')
        .select(`
          id, product_id, quantity,
          products (
            id, name, b2c_price, b2b_price, currency, supplier_id, shipping_cost,
            suppliers (id, business_name, user_id)
          )
        `)
        .eq('user_id', user.id);

      if (error) throw error;
      setCartItems(items as any);

      // Kept out of the cart query on purpose: if these columns are missing
      // (migration 20261207000000 not applied) the error must not empty the
      // cart — suppliers then simply count as shipping worldwide.
      const scopeSupplierIds = [...new Set(((items as any[]) || []).map(i => i.products?.supplier_id).filter(Boolean))];
      if (scopeSupplierIds.length > 0) {
        const { data: scopeRows, error: scopeError } = await supabase
          .from('suppliers')
          .select('id, ships_worldwide, ship_to_country_ids')
          .in('id', scopeSupplierIds);
        if (!scopeError && scopeRows) {
          const scopes: Record<string, SupplierShippingScope> = {};
          (scopeRows as any[]).forEach(row => {
            scopes[row.id] = { ships_worldwide: row.ships_worldwide, ship_to_country_ids: row.ship_to_country_ids };
          });
          setSupplierScopes(scopes);
        }
      }

      if (profile?.address) {
        setAddress(profile.address as any);
      }
    } catch (error) {
      console.error('Error loading checkout data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedCountry && cartItems.length > 0) {
      fetchShippingRates();
    }
  }, [selectedCountry, cartItems]);

  const fetchShippingRates = async () => {
    setCalculatingRates(true);
    try {
      const supplierIds = [...new Set(cartItems.map(item => item.products?.supplier_id).filter(Boolean))];
      
      if (supplierIds.length === 0 || !selectedCountry) return;

      const { data, error } = await supabase
        .from('supplier_shipping_rates')
        .select('supplier_id, shipping_charge, delivery_time_days')
        .eq('country_id', selectedCountry.id)
        .eq('is_active', true)
        .in('supplier_id', supplierIds);

      if (error) throw error;

      const ratesMap: SupplierRateMap = {};
      data?.forEach(rate => {
        ratesMap[rate.supplier_id] = {
          charge: rate.shipping_charge,
          deliveryDays: rate.delivery_time_days ?? null,
        };
      });

      setSupplierRates(ratesMap);
    } catch (err) {
      console.error('Error fetching rates', err);
    } finally {
      setCalculatingRates(false);
    }
  };

  const selectCountry = (c: Country) => {
    setSelectedCountry(c);
    setAddress({ ...address, country: c.name });
    setCountryModalVisible(false);
    setErrors({ ...errors, country: undefined });
  };

  const getPrice = (item: CartItem) => {
    if (!item.products) return 0;
    if (profile?.role === 'b2b' && item.products.b2b_price) return item.products.b2b_price;
    return item.products.b2c_price;
  };

  const getSupplierPackages = () => {
    const packagesMap: {
      [id: string]: {
        supplierId: string;
        supplierName: string;
        items: CartItem[];
        shippingFee: number;
        deliveryDays: number | null;
        hasRate: boolean;
      };
    } = {};

    cartItems.forEach((item) => {
      if (!item.products) return;
      const supplier = item.products.suppliers;
      const supplierId = item.products.supplier_id || 'unknown';
      const supplierName = supplier?.business_name || 'Global Supplier';

      if (!packagesMap[supplierId]) {
        let pkgShippingFee = 0;
        let deliveryDays: number | null = null;
        let hasRate = false;
        
        if (selectedCountry && supplierRates[supplierId] !== undefined) {
          pkgShippingFee = supplierRates[supplierId].charge;
          deliveryDays = supplierRates[supplierId].deliveryDays;
          hasRate = true;
        }

        packagesMap[supplierId] = {
          supplierId,
          supplierName,
          items: [],
          shippingFee: pkgShippingFee,
          deliveryDays,
          hasRate,
        };
      }
      packagesMap[supplierId].items.push(item);

      if (!packagesMap[supplierId].hasRate) {
        const itemShippingCost = item.products.shipping_cost || 0;
        packagesMap[supplierId].shippingFee += itemShippingCost * item.quantity;
      }
    });

    return Object.values(packagesMap);
  };

  const calculateTotalShipping = () => {
    const packages = getSupplierPackages();
    return packages.reduce((sum, pkg) => sum + pkg.shippingFee, 0);
  };

  const calculateSubtotal = () =>
    cartItems.reduce((sum, item) => {
      if (!item.products) return sum;
      return sum + getPrice(item) * item.quantity;
    }, 0);

  const calculateVat = (subtotal: number) => {
    if (!selectedCountry) return 0;
    if (selectedCountry.vat_type === 'included') return 0; // Don't add to total
    return (subtotal * selectedCountry.vat_percentage) / 100;
  };

  const calculateTotal = () => {
    const sub = calculateSubtotal();
    const ship = calculateTotalShipping();
    const vat = calculateVat(sub);
    return sub + ship + vat;
  };

  const validateAddress = () => {
    const newErrors: Partial<Address> = {};
    if (!(address?.street || '').trim()) newErrors.street = 'Required';
    if (!(address?.city || '').trim()) newErrors.city = 'Required';
    if (!(address?.state || '').trim()) newErrors.state = 'Required';
    if (!(address?.zipCode || '').trim()) newErrors.zipCode = 'Required';
    if (!selectedCountry) newErrors.country = 'Required';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handlePlaceOrder = async () => {
    if (!validateAddress()) {
      Alert.alert(t.error, 'Please complete shipping address and select a destination country.');
      return;
    }

    if (cartItems.length === 0) {
      Alert.alert(t.error, t.yourCartIsEmpty);
      return;
    }

    // Check if any supplier lacks a configured shipping rate for this country
    const packages = getSupplierPackages();

    // A supplier that limits its destinations cannot be ordered from elsewhere.
    const blocked = packages.filter(p => !supplierShipsTo(supplierScopes[p.supplierId], selectedCountry?.id));
    if (blocked.length > 0) {
      Alert.alert(
        'Cannot ship to this country',
        `${blocked.map(p => p.supplierName).join(', ')} ${blocked.length === 1 ? 'does' : 'do'} not ship to ${selectedCountry?.name}. Remove those items from your cart or choose another destination country.`
      );
      return;
    }
    const missingRates = packages.filter(p => !p.hasRate);
    if (missingRates.length > 0) {
      // In a real strict B2B, we might block this. But for now, we'll allow fallback.
      // Just log it or show a warning if we wanted strict mode.
    }

    setPlacing(true);

    try {
      const orderNumber = `ORD-${Date.now()}`;
      const isB2B = profile?.role === 'b2b';
      const defaultFallbackRate = isB2B ? 0.06 : 0.11;
      let globalDefaultRate = defaultFallbackRate;
      const supplierCommissionMap = new Map<string, number>();

      try {
        const cartSupplierIds = Array.from(
          new Set(cartItems.map((item) => item.products?.supplier_id).filter(Boolean))
        ) as string[];

        const [{ data: globalRates }, { data: suppRates }] = await Promise.all([
          (supabase.rpc as any)('get_platform_commission_rates'),
          cartSupplierIds.length > 0
            ? (supabase.rpc as any)('get_supplier_commission_rates', {
                p_supplier_ids: cartSupplierIds,
              })
            : Promise.resolve({ data: [] }),
        ]);

        if (globalRates) {
          const pct = isB2B
            ? Number(globalRates.b2b_commission_rate)
            : Number(globalRates.retail_commission_rate);
          if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
            globalDefaultRate = pct / 100;
          }
        }

        if (Array.isArray(suppRates)) {
          for (const r of suppRates) {
            const pct = isB2B ? Number(r.b2b_rate) : Number(r.retail_rate);
            if (r.supplier_id && Number.isFinite(pct) && pct >= 0 && pct <= 100) {
              supplierCommissionMap.set(r.supplier_id, pct / 100);
            }
          }
        }
      } catch (rateErr) {
        console.warn('Using fallback commission rates:', rateErr);
      }

      const rateForSupplier = (suppId: string | undefined) =>
        (suppId ? supplierCommissionMap.get(suppId) : undefined) ?? globalDefaultRate;

      const packages = getSupplierPackages();
      const supplierShippingBreakdown: Record<string, number> = {};
      for (const pkg of packages) {
        if (pkg.supplierId && pkg.supplierId !== 'unknown') {
          supplierShippingBreakdown[pkg.supplierId] =
            Math.round(pkg.shippingFee * 100) / 100;
        }
      }

      const subtotal = calculateSubtotal();
      const shippingFee = calculateTotalShipping();
      const vatAmount = calculateVat(subtotal);
      const total = calculateTotal();
      const currency = cartItems[0]?.products?.currency || 'USD';

      const draftOrderItems = cartItems
        .filter((item) => item.products)
        .map((item) => {
          const lineSubtotal = Math.round(getPrice(item) * item.quantity * 100) / 100;
          const commRate = rateForSupplier(item.products.supplier_id);
          const lineComm = Math.round(lineSubtotal * commRate * 100) / 100;
          const lineSupplierNet = Math.round((lineSubtotal - lineComm) * 100) / 100;
          return {
            product_id: item.product_id,
            supplier_id: item.products.supplier_id,
            product_name: item.products.name,
            quantity: item.quantity,
            unit_price: getPrice(item),
            subtotal: lineSubtotal,
            supplier_amount: lineSupplierNet,
            platform_commission: lineComm,
          };
        });

      const platformCommission =
        Math.round(
          draftOrderItems.reduce((sum, it) => sum + it.platform_commission, 0) * 100
        ) / 100;

      let confirmedPaymentIntentId: string | null = null;

      if (paymentMethod === 'card') {
        // Stripe Payment Flow (Separate Charges & Transfers via transfer_group)
        const uniqueSuppIds = Array.from(
          new Set(cartItems.map((i) => i.products?.supplier_id).filter(Boolean))
        );
        const supplierId = uniqueSuppIds.length === 1 ? uniqueSuppIds[0] : undefined;

        const { data: paymentIntentData, error: paymentIntentError } = await supabase.functions.invoke('create-payment-intent', {
          body: {
            amount: total,
            currency: currency.toLowerCase(),
            supplier_id: supplierId,
            is_b2b: isB2B,
            order_number: orderNumber,
          },
        });

        if (paymentIntentError) {
          let errMsg = paymentIntentError.message;
          if (paymentIntentError.context) {
            try {
              const b = await paymentIntentError.context.json();
              if (b.error) errMsg = b.error;
            } catch(e){}
          }
          throw new Error('Stripe Error: ' + errMsg);
        }
        if (!paymentIntentData?.clientSecret) {
          throw new Error('Failed to initialize payment.');
        }

        confirmedPaymentIntentId = paymentIntentData.paymentIntentId || null;

        const { error: initError } = await initPaymentSheet({
          merchantDisplayName: 'Sathun Global Marketplace',
          paymentIntentClientSecret: paymentIntentData.clientSecret,
          applePay: {
            merchantCountryCode: 'DE',
          },
        });

        if (initError) throw initError;

        const { error: presentError } = await presentPaymentSheet();
        if (presentError) {
          if (presentError.code === 'Canceled') {
             setPlacing(false);
             return;
          }
          throw presentError;
        }
      }

      const baseOrderPayload = {
        order_number: orderNumber,
        user_id: user?.id,
        status: 'pending',
        subtotal,
        tax: 0,
        shipping_fee: shippingFee,
        vat_amount: vatAmount,
        shipping_country_id: selectedCountry?.id,
        platform_commission: platformCommission,
        total,
        currency,
        shipping_address: address,
        billing_address: address,
      };

      let { data: order, error: orderError } = await supabase
        .from('orders')
        .insert({
          ...baseOrderPayload,
          supplier_shipping_breakdown: supplierShippingBreakdown,
        })
        .select()
        .single();

      if (orderError && orderError.message?.includes('supplier_shipping_breakdown')) {
        const retry = await supabase
          .from('orders')
          .insert(baseOrderPayload)
          .select()
          .single();
        order = retry.data;
        orderError = retry.error;
      }

      if (orderError) throw orderError;

      const orderItems = draftOrderItems.map((item) => ({
        ...item,
        order_id: order.id,
      }));

      const { error: itemsError } = await supabase.from('order_items').insert(orderItems);
      if (itemsError) throw itemsError;

      // Safe stock decrement (RPC with graceful fallback)
      await Promise.all(
        cartItems.map(async (item) => {
          if (!item.product_id || !item.quantity) return;
          try {
            const { error: rpcError } = await (supabase.rpc as any)('decrement_product_stock_safe', {
              p_product_id: item.product_id,
              p_quantity: item.quantity,
            });
            if (!rpcError) return;

            const { data: pData } = await supabase
              .from('products')
              .select('stock_quantity')
              .eq('id', item.product_id)
              .maybeSingle();

            if (pData && typeof pData.stock_quantity === 'number') {
              const newStock = Math.max(0, pData.stock_quantity - item.quantity);
              await supabase
                .from('products')
                .update({ stock_quantity: newStock })
                .eq('id', item.product_id);
            }
          } catch {
            // graceful
          }
        })
      );

      // Suppliers are notified by the database when the line items land
      // (trigger `on_new_order_items_notify_suppliers`).

      await supabase.from('payments').insert({
        order_id: order.id,
        payment_gateway: paymentMethod === 'card' ? 'stripe' : 'cash',
        transaction_id: confirmedPaymentIntentId,
        amount: total,
        currency,
        status: paymentMethod === 'card' ? 'completed' : 'pending',
        payment_method: paymentMethod,
        completed_at: paymentMethod === 'card' ? new Date().toISOString() : null,
      });

      // Trigger instant Stripe Connect split (Platform retains Commission + VAT;
      // each Supplier receives Items Net + Shipping Fee immediately).
      if (paymentMethod === 'card' && confirmedPaymentIntentId) {
        try {
          const { error: splitError } = await supabase.functions.invoke('process-order-transfers', {
            body: {
              order_id: order.id,
              payment_intent_id: confirmedPaymentIntentId,
            },
          });
          if (splitError) {
            console.warn('Instant split transfer warning:', splitError);
          }
        } catch (splitErr) {
          console.warn('Could not trigger process-order-transfers:', splitErr);
        }
      }

      const { error: deleteError } = await supabase
        .from('cart_items')
        .delete()
        .eq('user_id', user?.id);

      if (deleteError) throw deleteError;

      setPlacedOrderNumber(orderNumber);
      setPlacedTotal(total);
      setOrderSuccess(true);
    } catch (error: any) {
      console.error('Error placing order:', error);
      Alert.alert(t.error, error.message || t.error);
    } finally {
      setPlacing(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#1D4ED8" />
      </View>
    );
  }

  if (orderSuccess) {
    return (
      <View style={[styles.container, language.rtl && { direction: 'rtl' }]}>
        <View style={styles.successContainer}>
          <View style={styles.successIconWrap}>
            <CheckCircle size={64} color="#10B981" />
          </View>
          <Text style={styles.successTitle}>{t.orderPlaced}</Text>
          <Text style={styles.successSub}>{t.orderConfirmedMessage}</Text>

          <View style={styles.orderCard}>
            <View style={[styles.orderCardRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.orderCardLabel}>{t.orderNumber}</Text>
              <Text style={styles.orderCardValue}>{placedOrderNumber}</Text>
            </View>
            <View style={styles.orderCardDivider} />
            <View style={[styles.orderCardRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.orderCardLabel}>{t.totalPaid}</Text>
              <Text style={styles.orderCardAmount}>
                {cartItems[0]?.products?.currency || 'USD'} {placedTotal.toFixed(2)}
              </Text>
            </View>
            <View style={styles.orderCardDivider} />
            <View style={[styles.orderCardRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.orderCardLabel}>{t.payment}</Text>
              <Text style={styles.orderCardValue}>
                {paymentMethod === 'card' ? t.creditDebitCard : t.cashOnDelivery}
              </Text>
            </View>
            <View style={styles.orderCardDivider} />
            <View style={[styles.orderCardRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.orderCardLabel}>{t.status}</Text>
              <View style={styles.statusBadge}>
                <Text style={styles.statusBadgeText}>{t.pending}</Text>
              </View>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.viewOrdersBtn, language.rtl && { flexDirection: 'row-reverse' }]}
            onPress={() => router.replace('/(tabs)/orders')}
          >
            <Package size={18} color="#FFF" />
            <Text style={styles.viewOrdersBtnText}>{t.viewMyOrders}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.continueShoppingBtn, language.rtl && { flexDirection: 'row-reverse' }]}
            onPress={() => router.replace('/(tabs)/shop')}
          >
            <Text style={styles.continueShoppingText}>{t.continueShopping}</Text>
            <ArrowRight size={16} color="#1D4ED8" style={language.rtl && { transform: [{ rotate: '180deg' }] }} />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const subtotalAmount = calculateSubtotal();
  const vatAmount = calculateVat(subtotalAmount);
  const isVatIncluded = selectedCountry?.vat_type === 'included';

  return (
    <View style={[styles.container, language.rtl && { direction: 'rtl' }]}>
      <View style={[styles.header, language.rtl && { flexDirection: 'row-reverse' }]}>
        <TouchableOpacity 
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/shop')} 
          style={styles.backButton}
        >
          <ArrowLeft size={24} color="#111827" style={language.rtl && { transform: [{ rotate: '180deg' }] }} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t.checkout}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <View style={[styles.section, language.rtl && { alignItems: 'flex-end' }]}>
          <View style={[styles.sectionHeader, language.rtl && { flexDirection: 'row-reverse' }]}>
            <MapPin size={20} color="#1D4ED8" />
            <Text style={styles.sectionTitle}>{t.shippingAddress}</Text>
          </View>

          <TouchableOpacity 
            style={[styles.countryDropdown, errors.country && styles.inputError, language.rtl && { flexDirection: 'row-reverse' }]}
            onPress={() => setCountryModalVisible(true)}
          >
            <View style={[styles.row, { flex: 1, alignItems: 'center' }, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Globe size={18} color={selectedCountry ? "#111827" : "#94A3B8"} />
              <Text style={[styles.countryText, !selectedCountry && { color: '#94A3B8' }]}>
                {selectedCountry ? selectedCountry.name : "Select Destination Country"}
              </Text>
            </View>
            <ChevronDown size={20} color="#94A3B8" />
          </TouchableOpacity>

          <TextInput
            style={[styles.input, errors.street && styles.inputError, language.rtl && { textAlign: 'right' }]}
            placeholder={t.streetAddress}
            placeholderTextColor="#94A3B8"
            value={address.street || ''}
            onChangeText={(v) => { setAddress({ ...address, street: v }); setErrors({ ...errors, street: undefined }); }}
          />
          <TextInput
            style={[styles.input, errors.city && styles.inputError, language.rtl && { textAlign: 'right' }]}
            placeholder={t.city}
            placeholderTextColor="#94A3B8"
            value={address.city || ''}
            onChangeText={(v) => { setAddress({ ...address, city: v }); setErrors({ ...errors, city: undefined }); }}
          />
          <View style={[styles.row, language.rtl && { flexDirection: 'row-reverse' }]}>
            <TextInput
              style={[styles.input, styles.halfInput, errors.state && styles.inputError, language.rtl && { textAlign: 'right' }]}
              placeholder={t.state}
              placeholderTextColor="#94A3B8"
              value={address.state || ''}
              onChangeText={(v) => { setAddress({ ...address, state: v }); setErrors({ ...errors, state: undefined }); }}
            />
            <TextInput
              style={[styles.input, styles.halfInput, errors.zipCode && styles.inputError, language.rtl && { textAlign: 'right' }]}
              placeholder={t.zipCode}
              placeholderTextColor="#94A3B8"
              value={address.zipCode || ''}
              onChangeText={(v) => { setAddress({ ...address, zipCode: v }); setErrors({ ...errors, zipCode: undefined }); }}
            />
          </View>
        </View>

        <View style={[styles.section, language.rtl && { alignItems: 'flex-end' }]}>
          <View style={[styles.sectionHeader, language.rtl && { flexDirection: 'row-reverse' }]}>
            <CreditCard size={20} color="#1D4ED8" />
            <Text style={styles.sectionTitle}>{t.paymentMethod}</Text>
          </View>

          <TouchableOpacity
            style={[styles.paymentOption, paymentMethod === 'card' && styles.paymentOptionActive, language.rtl && { flexDirection: 'row-reverse' }]}
            onPress={() => setPaymentMethod('card')}
          >
            <View style={[styles.radioButton, paymentMethod === 'card' && styles.radioButtonActive, language.rtl && { marginRight: 0, marginLeft: 12 }]}>
              {paymentMethod === 'card' && <View style={styles.radioButtonInner} />}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.paymentOptionText}>{t.creditDebitCard} & Digital Wallets</Text>
              <PaymentBrandBadges />
              <Text style={styles.paymentSecureHint}>Official Support: Visa, Mastercard, AMEX, Stripe, Apple Pay, Google Pay</Text>
            </View>
          </TouchableOpacity>

          {/* Cash on Delivery option hidden for now */}
          {/* <TouchableOpacity
            style={[styles.paymentOption, paymentMethod === 'cash' && styles.paymentOptionActive, language.rtl && { flexDirection: 'row-reverse' }]}
            onPress={() => setPaymentMethod('cash')}
          >
            <View style={[styles.radioButton, paymentMethod === 'cash' && styles.radioButtonActive, language.rtl && { marginRight: 0, marginLeft: 12 }]}>
              {paymentMethod === 'cash' && <View style={styles.radioButtonInner} />}
            </View>
            <Text style={styles.paymentOptionText}>{t.cashOnDelivery}</Text>
          </TouchableOpacity> */}
        </View>

        <View style={[styles.section, language.rtl && { alignItems: 'flex-end' }]}>
          <Text style={[styles.sectionTitle, { marginBottom: 16 }, language.rtl && { textAlign: 'right' }]}>{t.orderSummary}</Text>
          
          {/* Multi-Vendor Package Breakdown */}
          {getSupplierPackages().map((pkg, idx) => (
            <View key={pkg.supplierId} style={styles.packageCard}>
              <View style={[styles.packageHeader, language.rtl && { flexDirection: 'row-reverse' }]}>
                <View style={styles.packageHeaderLeft}>
                  <Package size={16} color="#1D4ED8" />
                  <Text style={styles.packageNameText}>{pkg.supplierName}</Text>
                </View>
              </View>

              {pkg.items.map((item) => (
                <View key={item.id} style={[styles.orderItem, language.rtl && { flexDirection: 'row-reverse' }]}>
                  <Text style={[styles.orderItemName, language.rtl && { textAlign: 'right' }]} numberOfLines={1}>
                    {item.products?.name || 'Product'} x {item.quantity}
                  </Text>
                  <Text style={styles.orderItemPrice}>
                    {item.products?.currency || 'USD'} {(getPrice(item) * item.quantity).toFixed(2)}
                  </Text>
                </View>
              ))}

              <View style={[styles.packageFooterRow, language.rtl && { flexDirection: 'row-reverse' }]}>
                <Text style={styles.packageShippingLabel}>
                  {calculatingRates ? 'Calculating...' : !pkg.hasRate ? '🚚 Standard Shipping:' : '🚚 Supplier Direct Shipping:'}
                </Text>
                <Text style={styles.packageShippingValue}>
                  {pkg.items[0]?.products?.currency || 'USD'} {pkg.shippingFee.toFixed(2)}
                </Text>
              </View>
              {pkg.hasRate && pkg.deliveryDays && (
                <View style={[styles.packageFooterRow, { marginTop: 4 }, language.rtl && { flexDirection: 'row-reverse' }]}>
                  <Text style={styles.packageShippingLabel}>⏱ Est. Delivery:</Text>
                  <Text style={styles.packageDeliveryValue}>{pkg.deliveryDays} days</Text>
                </View>
              )}
            </View>
          ))}

          <View style={styles.divider} />
          
          <View style={[styles.summaryRow, language.rtl && { flexDirection: 'row-reverse' }]}>
            <Text style={styles.summaryLabel}>{t.subtotal}</Text>
            <Text style={styles.summaryValue}>
              {cartItems[0]?.products?.currency || 'USD'} {subtotalAmount.toFixed(2)}
            </Text>
          </View>
          
          <View style={[styles.summaryRow, language.rtl && { flexDirection: 'row-reverse' }]}>
            <Text style={styles.summaryLabel}>Total Shipping</Text>
            <Text style={styles.summaryValue}>
              {cartItems[0]?.products?.currency || 'USD'} {calculateTotalShipping().toFixed(2)}
            </Text>
          </View>

          {selectedCountry && (
            <View style={[styles.summaryRow, language.rtl && { flexDirection: 'row-reverse' }]}>
              <Text style={styles.summaryLabel}>
                VAT/Tax ({selectedCountry.vat_percentage}%)
                {isVatIncluded ? ' (Included in price)' : ''}
              </Text>
              <Text style={styles.summaryValue}>
                {isVatIncluded ? 'Included' : `+ ${cartItems[0]?.products?.currency || 'USD'} ${vatAmount.toFixed(2)}`}
              </Text>
            </View>
          )}
          
          <View style={styles.divider} />
          
          <View style={[styles.summaryRow, language.rtl && { flexDirection: 'row-reverse' }]}>
            <Text style={styles.summaryLabelBold}>{t.total}</Text>
            <Text style={styles.summaryValueBold}>
              {cartItems[0]?.products?.currency || 'USD'} {calculateTotal().toFixed(2)}
            </Text>
          </View>
        </View>

        <View style={{ height: 24 }} />
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom + 16, 34) }]}>
        <TouchableOpacity
          style={[styles.placeOrderButton, (placing || calculatingRates) && styles.placeOrderButtonDisabled]}
          onPress={handlePlaceOrder}
          disabled={placing || calculatingRates}
        >
          {placing ? (
            <ActivityIndicator color="#FFF" />
          ) : (
            <Text style={styles.placeOrderButtonText}>{t.placeOrder}</Text>
          )}
        </TouchableOpacity>
      </View>

      {/* Country Selection Modal */}
      <Modal visible={countryModalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Destination Country</Text>
              <TouchableOpacity onPress={() => setCountryModalVisible(false)}>
                <X size={24} color="#111827" />
              </TouchableOpacity>
            </View>
            <FlatList
              data={countries}
              keyExtractor={c => c.id}
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.countryRow} onPress={() => selectCountry(item)}>
                  <Text style={styles.countryRowText}>{item.name}</Text>
                  {selectedCountry?.id === item.id && <CheckCircle size={20} color="#1D4ED8" />}
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingTop: Platform.OS === 'web' ? 16 : 55, paddingBottom: 20,
    backgroundColor: '#FFF', borderBottomWidth: 1, borderBottomColor: '#E5E7EB',
  },
  backButton: {
    width: 40, height: 40, borderRadius: 12, backgroundColor: '#F8FAFC',
    justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#E2E8F0',
  },
  headerTitle: { fontSize: 20, fontWeight: '700', color: '#111827' },
  content: { flex: 1 },
  section: { backgroundColor: '#FFF', padding: 20, marginTop: 12 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: '#111827', marginLeft: 8 },
  countryDropdown: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderWidth: 1.5, borderColor: '#E2E8F0', borderRadius: 10,
    padding: 12, marginBottom: 12, backgroundColor: '#F8FAFC',
  },
  countryText: { fontSize: 15, color: '#111827', marginLeft: 8 },
  input: {
    borderWidth: 1.5, borderColor: '#E2E8F0', borderRadius: 10,
    padding: 12, fontSize: 15, marginBottom: 12,
    backgroundColor: '#F8FAFC', color: '#111827',
  },
  inputError: { borderColor: '#EF4444', backgroundColor: '#FEF2F2' },
  row: { flexDirection: 'row', gap: 12 },
  halfInput: { flex: 1 },
  paymentOption: {
    flexDirection: 'row', alignItems: 'center', padding: 16,
    borderWidth: 1.5, borderColor: '#E2E8F0', borderRadius: 12, marginBottom: 12,
    backgroundColor: '#F8FAFC',
  },
  paymentOptionActive: { borderColor: '#1D4ED8', backgroundColor: '#EFF6FF' },
  radioButton: {
    width: 20, height: 20, borderRadius: 10, borderWidth: 2,
    borderColor: '#D1D5DB', justifyContent: 'center', alignItems: 'center', marginRight: 12,
  },
  radioButtonActive: { borderColor: '#1D4ED8' },
  radioButtonInner: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#1D4ED8' },
  paymentOptionText: { fontSize: 15, color: '#111827', fontWeight: '700' },
  brandLogosRow: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8, marginBottom: 4,
  },
  brandBadge: {
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5, justifyContent: 'center', alignItems: 'center', minWidth: 42, height: 22,
  },
  brandBadgeText: { fontSize: 10, letterSpacing: 0.5 },
  paymentSecureHint: { fontSize: 11, color: '#64748B', marginTop: 2 },
  orderItem: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', paddingVertical: 8,
  },
  orderItemName: { flex: 1, fontSize: 14, color: '#6B7280', marginRight: 12 },
  orderItemPrice: { fontSize: 14, fontWeight: '600', color: '#111827' },
  divider: { height: 1, backgroundColor: '#E5E7EB', marginVertical: 10 },
  summaryRow: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', paddingVertical: 6,
  },
  summaryLabel: { fontSize: 14, color: '#6B7280' },
  summaryValue: { fontSize: 14, color: '#111827' },
  summaryValueGreen: { fontSize: 14, color: '#10B981', fontWeight: '600' },
  summaryLabelBold: { fontSize: 16, fontWeight: '700', color: '#111827' },
  summaryValueBold: { fontSize: 18, fontWeight: '800', color: '#1D4ED8' },
  footer: {
    backgroundColor: '#FFF', padding: 20,
    borderTopWidth: 1, borderTopColor: '#E5E7EB',
  },
  placeOrderButton: {
    backgroundColor: '#1D4ED8', paddingVertical: 16,
    borderRadius: 14, alignItems: 'center',
  },
  placeOrderButtonDisabled: { opacity: 0.6 },
  placeOrderButtonText: { color: '#FFF', fontSize: 17, fontWeight: '700' },

  successContainer: {
    flex: 1, justifyContent: 'center', alignItems: 'center',
    paddingHorizontal: 28, gap: 16,
  },
  successIconWrap: {
    width: 100, height: 100, borderRadius: 50,
    backgroundColor: '#ECFDF5', justifyContent: 'center', alignItems: 'center',
    marginBottom: 8,
  },
  successTitle: { fontSize: 28, fontWeight: '800', color: '#111827', letterSpacing: -0.5 },
  successSub: { fontSize: 15, color: '#6B7280', textAlign: 'center', lineHeight: 22 },
  orderCard: {
    width: '100%', backgroundColor: '#FFF', borderRadius: 16,
    padding: 20, borderWidth: 1, borderColor: '#E2E8F0', marginTop: 8,
  },
  orderCardRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8,
  },
  orderCardDivider: { height: 1, backgroundColor: '#F1F5F9' },
  orderCardLabel: { fontSize: 13, color: '#94A3B8', fontWeight: '500' },
  orderCardValue: { fontSize: 14, fontWeight: '700', color: '#111827' },
  orderCardAmount: { fontSize: 16, fontWeight: '800', color: '#10B981' },
  statusBadge: {
    backgroundColor: '#FEF9C3', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4,
    borderWidth: 1, borderColor: '#FDE68A',
  },
  statusBadgeText: { fontSize: 12, fontWeight: '700', color: '#92400E' },
  viewOrdersBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#1D4ED8', paddingHorizontal: 32, paddingVertical: 15,
    borderRadius: 14, width: '100%', justifyContent: 'center', marginTop: 8,
  },
  viewOrdersBtnText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  continueShoppingBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingVertical: 10,
  },
  continueShoppingText: { fontSize: 15, fontWeight: '600', color: '#1D4ED8' },

  packageCard: {
    backgroundColor: '#F8FAFC', borderRadius: 12, padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: '#E2E8F0', width: '100%',
  },
  packageHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', paddingBottom: 8,
  },
  packageHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  packageNameText: { fontSize: 14, fontWeight: '700', color: '#1E293B' },
  packageFooterRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#E2E8F0', borderStyle: 'dashed',
  },
  packageShippingLabel: { fontSize: 12, fontWeight: '600', color: '#64748B' },
  packageShippingValue: { fontSize: 13, fontWeight: '700', color: '#10B981' },
  packageDeliveryValue: { fontSize: 13, fontWeight: '600', color: '#6B7280' },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalContent: { backgroundColor: '#FFF', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, maxHeight: '80%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 20, fontWeight: '800', color: '#111827' },
  countryRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  countryRowText: { fontSize: 16, color: '#1E293B' },
});
