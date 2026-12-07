import { useState, useEffect, useMemo } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, TextInput, ActivityIndicator, Alert, Modal, KeyboardAvoidingView, Platform, Switch, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Globe, Search, Edit2, CheckCircle2, DollarSign, X, AlertCircle, MapPin, ChevronRight, CheckSquare, Square } from 'lucide-react-native';
import { router } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import type { Palette } from '@/constants/Colors';
import { SHIPPING_REGIONS, regionOfCountry } from '@/constants/ShippingRegions';

type Country = {
  id: string;
  name: string;
  code: string;
};

type ShippingRate = {
  id: string;
  country_id: string;
  shipping_charge: number;
  delivery_time_days: number | null;
  is_active: boolean;
};

type CombinedRate = Country & {
  rate_id?: string;
  shipping_charge?: number;
  delivery_time_days?: number | null;
  is_configured: boolean;
  is_active: boolean;
};

export default function SupplierShippingRates() {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  
  const [rates, setRates] = useState<CombinedRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRate, setEditingRate] = useState<CombinedRate | null>(null);
  const [saving, setSaving] = useState(false);
  const [supplierId, setSupplierId] = useState<string | null>(null);

  // Form State
  const [formCharge, setFormCharge] = useState('');
  const [formDays, setFormDays] = useState('');
  const [formActive, setFormActive] = useState(true);

  // Shipping destinations: worldwide, or only selected countries
  // (suppliers.ships_worldwide / ship_to_country_ids, migration 20261207000000).
  const [countries, setCountries] = useState<Country[]>([]);
  const [scopeAvailable, setScopeAvailable] = useState(false);
  const [shipsWorldwide, setShipsWorldwide] = useState(true);
  const [shipToIds, setShipToIds] = useState<string[]>([]);
  const [destModalVisible, setDestModalVisible] = useState(false);
  const [draftWorldwide, setDraftWorldwide] = useState(true);
  const [draftIds, setDraftIds] = useState<Set<string>>(new Set());
  const [destSearch, setDestSearch] = useState('');
  const [savingDest, setSavingDest] = useState(false);

  useEffect(() => {
    if (user?.id) {
      loadData();
    }
  }, [user?.id]);

  const loadData = async () => {
    try {
      setLoading(true);
      
      // Get supplier profile
      const { data: supplierData } = await supabase
        .from('suppliers')
        .select('id')
        .eq('user_id', user!.id)
        .single();
        
      if (!supplierData) {
        Alert.alert('Error', 'Supplier profile not found');
        return;
      }
      
      const suppId = supplierData.id;
      setSupplierId(suppId);

      // Get all active countries
      const { data: countriesData, error: countriesError } = await supabase
        .from('countries')
        .select('*')
        .eq('is_active', true)
        .order('name');
        
      if (countriesError) throw countriesError;
      setCountries((countriesData || []) as Country[]);

      // Asked for separately so that a database without these columns yet
      // still loads the rates below; the destinations row is then hidden.
      const { data: scopeData, error: scopeError } = await supabase
        .from('suppliers')
        .select('ships_worldwide, ship_to_country_ids')
        .eq('id', suppId)
        .maybeSingle();

      if (!scopeError && scopeData) {
        setScopeAvailable(true);
        setShipsWorldwide((scopeData as any).ships_worldwide !== false);
        setShipToIds(((scopeData as any).ship_to_country_ids || []) as string[]);
      } else {
        setScopeAvailable(false);
      }

      // Get supplier rates
      const { data: ratesData, error: ratesError } = await supabase
        .from('supplier_shipping_rates')
        .select('*')
        .eq('supplier_id', suppId);
        
      if (ratesError) throw ratesError;

      // Combine them
      const combined: CombinedRate[] = (countriesData || []).map((country) => {
        const existingRate = ratesData?.find(r => r.country_id === country.id);
        if (existingRate) {
          return {
            ...country,
            rate_id: existingRate.id,
            shipping_charge: existingRate.shipping_charge,
            delivery_time_days: existingRate.delivery_time_days,
            is_configured: true,
            is_active: existingRate.is_active,
          };
        }
        return {
          ...country,
          is_configured: false,
          is_active: false,
        };
      });

      setRates(combined);
    } catch (error: any) {
      Alert.alert('Error loading data', error.message);
    } finally {
      setLoading(false);
    }
  };

  const handleEdit = (rate: CombinedRate) => {
    setEditingRate(rate);
    setFormCharge(rate.shipping_charge !== undefined ? rate.shipping_charge.toString() : '');
    setFormDays(rate.delivery_time_days ? rate.delivery_time_days.toString() : '');
    setFormActive(rate.is_configured ? rate.is_active : true);
    setModalVisible(true);
  };

  const handleSave = async () => {
    if (!editingRate || !supplierId) return;
    
    if (formCharge === '') {
      Alert.alert('Validation', 'Shipping charge is required. Enter 0 for free shipping.');
      return;
    }
    
    setSaving(true);
    
    const payload = {
      supplier_id: supplierId,
      country_id: editingRate.id,
      shipping_charge: parseFloat(formCharge) || 0,
      delivery_time_days: formDays ? parseInt(formDays, 10) : null,
      is_active: formActive,
    };

    try {
      if (editingRate.rate_id) {
        // Update existing
        const { error } = await supabase
          .from('supplier_shipping_rates')
          .update(payload)
          .eq('id', editingRate.rate_id);
        if (error) throw error;
      } else {
        // Insert new
        const { error } = await supabase
          .from('supplier_shipping_rates')
          .insert([payload]);
        if (error) throw error;
      }
      
      setModalVisible(false);
      loadData();
    } catch (error: any) {
      Alert.alert('Error saving rate', error.message);
    } finally {
      setSaving(false);
    }
  };

  const openDestinations = () => {
    setDraftWorldwide(shipsWorldwide);
    setDraftIds(new Set(shipToIds));
    setDestSearch('');
    setDestModalVisible(true);
  };

  const toggleDraftCountry = (id: string) => {
    setDraftIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Ticks the whole region, or clears it when it is already fully ticked.
  const toggleDraftRegion = (ids: string[]) => {
    setDraftIds(prev => {
      const next = new Set(prev);
      const allOn = ids.every(id => next.has(id));
      ids.forEach(id => (allOn ? next.delete(id) : next.add(id)));
      return next;
    });
  };

  const saveDestinations = async () => {
    if (!supplierId) return;
    if (!draftWorldwide && draftIds.size === 0) {
      Alert.alert('Validation', 'Select at least one country, or switch to Worldwide.');
      return;
    }

    setSavingDest(true);
    const ids = Array.from(draftIds);
    const { data, error } = await supabase
      .from('suppliers')
      .update({ ships_worldwide: draftWorldwide, ship_to_country_ids: ids } as any)
      .eq('id', supplierId)
      .select('id');
    setSavingDest(false);

    if (error || !data || data.length === 0) {
      Alert.alert('Could not save destinations', error?.message || 'The change was not saved. Please try again.');
      return;
    }

    setShipsWorldwide(draftWorldwide);
    setShipToIds(ids);
    setDestModalVisible(false);
  };

  const regionGroups = SHIPPING_REGIONS
    .map(region => ({
      ...region,
      ids: countries.filter(c => regionOfCountry(c.code) === region.key).map(c => c.id),
    }))
    .filter(region => region.ids.length > 0);

  const destCountries = countries.filter(c =>
    c.name.toLowerCase().includes(destSearch.toLowerCase()) ||
    c.code.toLowerCase().includes(destSearch.toLowerCase())
  );

  const filteredRates = rates.filter(r => 
    r.name.toLowerCase().includes(search.toLowerCase()) || 
    r.code.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + 20 }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <ArrowLeft size={24} color={Colors.text.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Shipping Rates</Text>
        <View style={styles.headerRight} />
      </View>

      <View style={styles.infoBanner}>
        <AlertCircle size={20} color={Colors.primary} />
        <Text style={styles.infoText}>Configure your shipping charges for each destination country to allow international buyers to place orders.</Text>
      </View>

      {scopeAvailable && (
        <TouchableOpacity style={styles.destRow} onPress={openDestinations} activeOpacity={0.7}>
          <View style={styles.destIcon}>
            {shipsWorldwide ? <Globe size={18} color={Colors.primary} /> : <MapPin size={18} color={Colors.primary} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.destTitle}>Shipping destinations</Text>
            <Text style={styles.destValue}>
              {shipsWorldwide
                ? 'Worldwide'
                : `${shipToIds.length} ${shipToIds.length === 1 ? 'country' : 'countries'} selected`}
            </Text>
          </View>
          <ChevronRight size={20} color={Colors.text.tertiary} />
        </TouchableOpacity>
      )}

      <View style={styles.searchContainer}>
        <Search size={20} color={Colors.text.tertiary} style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search countries..."
          placeholderTextColor={Colors.text.tertiary}
          value={search}
          onChangeText={setSearch}
        />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={Colors.primary} />
        </View>
      ) : (
        <FlatList
          data={filteredRates}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContainer}
          renderItem={({ item }) => (
            <View style={[styles.rateCard, !item.is_configured && { opacity: 0.7 }]}>
              <View style={styles.cardHeader}>
                <View style={styles.cardTitleWrap}>
                  <Globe size={20} color={item.is_configured ? Colors.primary : Colors.text.tertiary} />
                  <Text style={styles.countryName}>{item.name}</Text>
                </View>
                {item.is_configured && item.is_active ? (
                  <View style={styles.activeBadge}>
                    <CheckCircle2 size={12} color="#10B981" />
                    <Text style={styles.activeText}>Active</Text>
                  </View>
                ) : item.is_configured ? (
                  <View style={styles.inactiveBadge}>
                    <Text style={styles.inactiveText}>Inactive</Text>
                  </View>
                ) : (
                  <View style={styles.unconfiguredBadge}>
                    <Text style={styles.unconfiguredText}>Not Set</Text>
                  </View>
                )}
              </View>
              <View style={styles.cardBody}>
                {item.is_configured ? (
                  <>
                    <View style={styles.infoCol}>
                      <Text style={styles.infoLabel}>Shipping Fee</Text>
                      <Text style={styles.infoValue}>${item.shipping_charge?.toFixed(2)}</Text>
                    </View>
                    <View style={styles.infoCol}>
                      <Text style={styles.infoLabel}>Est. Delivery</Text>
                      <Text style={styles.infoValue}>{item.delivery_time_days ? `${item.delivery_time_days} days` : '--'}</Text>
                    </View>
                  </>
                ) : (
                  <Text style={styles.noRateText}>No shipping rate configured for this country.</Text>
                )}
                <TouchableOpacity onPress={() => handleEdit(item)} style={styles.editBtn}>
                  <Edit2 size={18} color={item.is_configured ? Colors.primary : Colors.text.tertiary} />
                </TouchableOpacity>
              </View>
            </View>
          )}
        />
      )}

      {/* Shipping destinations modal */}
      <Modal visible={destModalVisible} transparent animationType="slide" onRequestClose={() => setDestModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '88%', paddingBottom: insets.bottom + 16 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Shipping destinations</Text>
              <TouchableOpacity onPress={() => setDestModalVisible(false)}>
                <X size={24} color={Colors.text.primary} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.modeOption, draftWorldwide && styles.modeOptionActive]}
              onPress={() => setDraftWorldwide(true)}
            >
              <Globe size={20} color={draftWorldwide ? Colors.primary : Colors.text.tertiary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.modeTitle}>Worldwide</Text>
                <Text style={styles.modeDesc}>Ship to every country on the platform</Text>
              </View>
              {draftWorldwide && <CheckCircle2 size={20} color={Colors.primary} />}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.modeOption, !draftWorldwide && styles.modeOptionActive]}
              onPress={() => setDraftWorldwide(false)}
            >
              <MapPin size={20} color={!draftWorldwide ? Colors.primary : Colors.text.tertiary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.modeTitle}>Selected regions / countries</Text>
                <Text style={styles.modeDesc}>Ship only to the countries you tick below</Text>
              </View>
              {!draftWorldwide && <CheckCircle2 size={20} color={Colors.primary} />}
            </TouchableOpacity>

            {!draftWorldwide && (
              <>
                {regionGroups.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.regionRow} contentContainerStyle={{ gap: 8 }}>
                    {regionGroups.map(region => {
                      const on = region.ids.filter(id => draftIds.has(id)).length;
                      const all = on === region.ids.length;
                      return (
                        <TouchableOpacity
                          key={region.key}
                          style={[styles.regionChip, all && styles.regionChipActive]}
                          onPress={() => toggleDraftRegion(region.ids)}
                        >
                          <Text style={[styles.regionChipText, all && styles.regionChipTextActive]}>
                            {region.label} {on}/{region.ids.length}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}

                <View style={styles.destToolbar}>
                  <Text style={styles.destCount}>{draftIds.size} of {countries.length} selected</Text>
                  <TouchableOpacity onPress={() => setDraftIds(new Set(countries.map(c => c.id)))}>
                    <Text style={styles.destLink}>Select all</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setDraftIds(new Set())}>
                    <Text style={[styles.destLink, { color: Colors.text.tertiary }]}>Clear</Text>
                  </TouchableOpacity>
                </View>

                <TextInput
                  style={[styles.input, { marginBottom: 8 }]}
                  placeholder="Search countries..."
                  placeholderTextColor={Colors.text.tertiary}
                  value={destSearch}
                  onChangeText={setDestSearch}
                />

                <FlatList
                  data={destCountries}
                  keyExtractor={(item) => item.id}
                  style={styles.destList}
                  keyboardShouldPersistTaps="handled"
                  ListEmptyComponent={<Text style={styles.noRateText}>No countries match your search.</Text>}
                  renderItem={({ item }) => {
                    const checked = draftIds.has(item.id);
                    return (
                      <TouchableOpacity style={styles.destCountryRow} onPress={() => toggleDraftCountry(item.id)}>
                        {checked
                          ? <CheckSquare size={20} color={Colors.primary} />
                          : <Square size={20} color={Colors.text.tertiary} />}
                        <Text style={styles.destCountryName}>{item.name}</Text>
                        <Text style={styles.destCountryCode}>{item.code}</Text>
                      </TouchableOpacity>
                    );
                  }}
                />
              </>
            )}

            <TouchableOpacity style={[styles.saveBtn, { marginTop: 16, marginBottom: 0 }]} onPress={saveDestinations} disabled={savingDest}>
              {savingDest ? <ActivityIndicator color="#FFF" /> : <Text style={styles.saveBtnText}>Save destinations</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Edit Modal */}
      <Modal visible={modalVisible} transparent animationType="slide">
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Set Rate: {editingRate?.name}</Text>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <X size={24} color={Colors.text.primary} />
              </TouchableOpacity>
            </View>

            <Text style={styles.label}>Shipping Charge (USD)</Text>
            <View style={styles.inputWithIcon}>
              <DollarSign size={20} color={Colors.text.tertiary} />
              <TextInput 
                style={styles.flexInput} 
                value={formCharge} 
                onChangeText={setFormCharge} 
                keyboardType="decimal-pad" 
                placeholder="0.00" 
              />
            </View>
            <Text style={styles.helpText}>Enter 0 for free shipping</Text>

            <Text style={styles.label}>Est. Delivery Time (Days)</Text>
            <TextInput 
              style={styles.input} 
              value={formDays} 
              onChangeText={setFormDays} 
              keyboardType="number-pad" 
              placeholder="e.g. 7" 
            />

            <View style={styles.switchRow}>
              <View>
                <Text style={styles.label}>Enable Shipping</Text>
                <Text style={styles.switchHelp}>Allow buyers from this country</Text>
              </View>
              <Switch value={formActive} onValueChange={setFormActive} />
            </View>

            <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
              {saving ? <ActivityIndicator color="#FFF" /> : <Text style={styles.saveBtnText}>Save Rate</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const createStyles = (Colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background.primary },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingBottom: 16, backgroundColor: Colors.background.secondary,
    borderBottomWidth: 1, borderBottomColor: Colors.border.medium,
  },
  backBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'flex-start' },
  headerRight: { width: 40 },
  headerTitle: { fontSize: 18, fontWeight: '800', color: Colors.text.primary },
  infoBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16,
    backgroundColor: Colors.background.tertiary, borderBottomWidth: 1, borderBottomColor: Colors.border.medium,
  },
  infoText: { flex: 1, fontSize: 13, color: Colors.text.secondary, lineHeight: 18 },
  searchContainer: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.background.secondary,
    margin: 16, paddingHorizontal: 16, borderRadius: 12, height: 48,
    borderWidth: 1, borderColor: Colors.border.medium,
  },
  searchIcon: { marginRight: 10 },
  searchInput: { flex: 1, fontSize: 15, color: Colors.text.primary },
  listContainer: { paddingHorizontal: 16, paddingBottom: 40, gap: 12 },
  rateCard: {
    backgroundColor: Colors.background.secondary, borderRadius: 16, padding: 16,
    borderWidth: 1, borderColor: Colors.border.medium,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  cardTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  countryName: { fontSize: 16, fontWeight: '700', color: Colors.text.primary },
  activeBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#D1FAE5', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  activeText: { fontSize: 11, fontWeight: '700', color: '#065F46' },
  inactiveBadge: { backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  inactiveText: { fontSize: 11, fontWeight: '700', color: '#991B1B' },
  unconfiguredBadge: { backgroundColor: Colors.background.tertiary, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  unconfiguredText: { fontSize: 11, fontWeight: '700', color: Colors.text.tertiary },
  cardBody: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  infoCol: { gap: 4, flex: 1 },
  infoLabel: { fontSize: 12, color: Colors.text.tertiary },
  infoValue: { fontSize: 16, fontWeight: '700', color: Colors.text.primary },
  noRateText: { flex: 1, fontSize: 13, color: Colors.text.tertiary, fontStyle: 'italic', paddingRight: 16 },
  editBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: Colors.background.tertiary, justifyContent: 'center', alignItems: 'center' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalContent: { backgroundColor: Colors.background.primary, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 20, fontWeight: '800', color: Colors.text.primary },
  label: { fontSize: 14, fontWeight: '600', color: Colors.text.secondary, marginBottom: 8, marginTop: 16 },
  helpText: { fontSize: 12, color: Colors.text.tertiary, marginTop: 4 },
  input: {
    backgroundColor: Colors.background.secondary, borderWidth: 1, borderColor: Colors.border.medium,
    borderRadius: 12, height: 48, paddingHorizontal: 16, fontSize: 16, color: Colors.text.primary,
  },
  inputWithIcon: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.background.secondary,
    borderWidth: 1, borderColor: Colors.border.medium, borderRadius: 12, height: 48, paddingHorizontal: 16, gap: 8,
  },
  flexInput: { flex: 1, fontSize: 16, color: Colors.text.primary },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 24 },
  switchHelp: { fontSize: 12, color: Colors.text.tertiary, marginTop: 2 },
  saveBtn: {
    backgroundColor: Colors.primary, height: 52, borderRadius: 16,
    justifyContent: 'center', alignItems: 'center', marginTop: 32, marginBottom: 20,
  },
  saveBtnText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  destRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    marginHorizontal: 16, marginTop: 16, padding: 14, borderRadius: 14,
    backgroundColor: Colors.background.secondary, borderWidth: 1, borderColor: Colors.border.medium,
  },
  destIcon: {
    width: 38, height: 38, borderRadius: 12, backgroundColor: Colors.background.tertiary,
    justifyContent: 'center', alignItems: 'center',
  },
  destTitle: { fontSize: 12, color: Colors.text.tertiary },
  destValue: { fontSize: 15, fontWeight: '700', color: Colors.text.primary, marginTop: 2 },
  modeOption: {
    flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, marginBottom: 10,
    borderWidth: 1.5, borderColor: Colors.border.medium, backgroundColor: Colors.background.secondary,
  },
  modeOptionActive: { borderColor: Colors.primary, backgroundColor: Colors.background.tertiary },
  modeTitle: { fontSize: 15, fontWeight: '700', color: Colors.text.primary },
  modeDesc: { fontSize: 12, color: Colors.text.tertiary, marginTop: 2 },
  regionRow: { flexGrow: 0, marginTop: 4, marginBottom: 10 },
  regionChip: {
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
    borderWidth: 1, borderColor: Colors.border.medium, backgroundColor: Colors.background.secondary,
  },
  regionChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  regionChipText: { fontSize: 12, fontWeight: '700', color: Colors.text.secondary },
  regionChipTextActive: { color: '#FFF' },
  destToolbar: { flexDirection: 'row', alignItems: 'center', gap: 16, marginBottom: 8 },
  destCount: { flex: 1, fontSize: 13, fontWeight: '700', color: Colors.text.secondary },
  destLink: { fontSize: 13, fontWeight: '700', color: Colors.primary },
  destList: { flexGrow: 0, maxHeight: 260 },
  destCountryRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11,
    borderBottomWidth: 1, borderBottomColor: Colors.border.medium,
  },
  destCountryName: { flex: 1, fontSize: 15, color: Colors.text.primary },
  destCountryCode: { fontSize: 12, fontWeight: '700', color: Colors.text.tertiary },
});
