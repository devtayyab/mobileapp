/**
 * The parts of the supplier product form that deal with HOW a product is
 * sold: the selling option, the wholesale price levels and the variations.
 * Used by app/supplier/add-product.tsx and app/supplier/edit-product.tsx so
 * the two screens stay identical.
 */
import { useMemo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, Switch } from 'react-native';
import { Plus, Trash2 } from 'lucide-react-native';
import { useTheme } from '@/contexts/ThemeContext';
import type { Palette } from '@/constants/Colors';
import type { SellingMode } from '@/lib/pricing';
import { draftName, type TierDraft, type VariantDraft } from '@/lib/product-terms';

const SELLING_OPTIONS: { value: SellingMode; title: string; sub: string }[] = [
  { value: 'retail', title: 'Retail only', sub: 'Sold to everyone at the retail price' },
  { value: 'wholesale', title: 'Wholesale only', sub: 'Business accounts only, in bulk' },
  { value: 'both', title: 'Retail & wholesale', sub: 'Both, from the same stock' },
];

export function SellingModePicker({
  value,
  onChange,
}: {
  value: SellingMode;
  onChange: (mode: SellingMode) => void;
}) {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);

  return (
    <View style={styles.modeList}>
      {SELLING_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <TouchableOpacity
            key={option.value}
            style={[styles.modeOption, active && styles.modeOptionActive]}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }}
          >
            <View style={[styles.radio, active && styles.radioActive]}>
              {active && <View style={styles.radioDot} />}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.modeTitle, active && styles.modeTitleActive]}>{option.title}</Text>
              <Text style={styles.modeSub}>{option.sub}</Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function TierEditor({
  tiers,
  onChange,
  compact,
}: {
  tiers: TierDraft[];
  onChange: (tiers: TierDraft[]) => void;
  compact?: boolean;
}) {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);

  const update = (index: number, patch: Partial<TierDraft>) =>
    onChange(tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)));

  return (
    <View>
      {tiers.map((tier, index) => (
        <View key={index} style={styles.tierRow}>
          <View style={{ flex: 1 }}>
            {index === 0 && <Text style={styles.smallLabel}>From quantity</Text>}
            <TextInput
              style={[styles.input, compact && styles.inputCompact]}
              placeholder="e.g. 500"
              placeholderTextColor="#94A3B8"
              value={tier.min_quantity}
              onChangeText={(t) => update(index, { min_quantity: t })}
              keyboardType="number-pad"
            />
          </View>
          <View style={{ flex: 1 }}>
            {index === 0 && <Text style={styles.smallLabel}>Unit price (USD)</Text>}
            <TextInput
              style={[styles.input, compact && styles.inputCompact]}
              placeholder="0.00"
              placeholderTextColor="#94A3B8"
              value={tier.unit_price}
              onChangeText={(t) => update(index, { unit_price: t })}
              keyboardType="decimal-pad"
            />
          </View>
          <TouchableOpacity
            style={[styles.removeBtn, index === 0 && { marginTop: 20 }]}
            onPress={() => onChange(tiers.filter((_, i) => i !== index))}
            accessibilityLabel="Remove price level"
          >
            <Trash2 size={16} color="#EF4444" />
          </TouchableOpacity>
        </View>
      ))}
      <TouchableOpacity
        style={styles.addRowBtn}
        onPress={() => onChange([...tiers, { min_quantity: '', unit_price: '' }])}
      >
        <Plus size={15} color={Colors.secondary} />
        <Text style={styles.addRowBtnText}>Add price level</Text>
      </TouchableOpacity>
    </View>
  );
}

export function VariantEditor({
  enabled,
  onToggle,
  canEnable,
  variants,
  onChange,
  showRetail,
  showWholesale,
}: {
  enabled: boolean;
  onToggle: (on: boolean) => void;
  /** False until at least one colour or size has been chosen. */
  canEnable: boolean;
  variants: VariantDraft[];
  onChange: (variants: VariantDraft[]) => void;
  showRetail: boolean;
  showWholesale: boolean;
}) {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);

  const update = (index: number, patch: Partial<VariantDraft>) =>
    onChange(variants.map((variant, i) => (i === index ? { ...variant, ...patch } : variant)));

  const total = variants.reduce((sum, v) => sum + (parseInt(v.stock_quantity) || 0), 0);

  return (
    <View>
      <View style={styles.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.label}>Track stock and SKU per variation</Text>
          <Text style={styles.hint}>
            {canEnable
              ? 'Each colour / size combination gets its own stock, SKU and optional prices.'
              : 'Choose at least one colour or size above first.'}
          </Text>
        </View>
        <Switch
          value={enabled && canEnable}
          onValueChange={onToggle}
          disabled={!canEnable}
          trackColor={{ true: Colors.secondary, false: '#CBD5E1' }}
        />
      </View>

      {enabled && canEnable && (
        <View style={{ marginTop: 10 }}>
          <Text style={styles.hint}>
            Leave a price empty to use the product&apos;s price. Total stock: {total}
          </Text>
          {variants.map((variant, index) => (
            <View key={draftName(variant)} style={styles.variantCard}>
              <Text style={styles.variantName}>{draftName(variant)}</Text>
              <View style={styles.pairRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.smallLabel}>Stock</Text>
                  <TextInput
                    style={[styles.input, styles.inputCompact]}
                    placeholder="0"
                    placeholderTextColor="#94A3B8"
                    value={variant.stock_quantity}
                    onChangeText={(t) => update(index, { stock_quantity: t })}
                    keyboardType="number-pad"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.smallLabel}>SKU</Text>
                  <TextInput
                    style={[styles.input, styles.inputCompact]}
                    placeholder="SKU"
                    placeholderTextColor="#94A3B8"
                    value={variant.sku}
                    onChangeText={(t) => update(index, { sku: t })}
                    autoCapitalize="characters"
                  />
                </View>
              </View>
              {(showRetail || showWholesale) && (
                <View style={styles.pairRow}>
                  {showRetail && (
                    <View style={{ flex: 1 }}>
                      <Text style={styles.smallLabel}>Retail price (optional)</Text>
                      <TextInput
                        style={[styles.input, styles.inputCompact]}
                        placeholder="Product price"
                        placeholderTextColor="#94A3B8"
                        value={variant.b2c_price}
                        onChangeText={(t) => update(index, { b2c_price: t })}
                        keyboardType="decimal-pad"
                      />
                    </View>
                  )}
                  {showWholesale && (
                    <View style={{ flex: 1 }}>
                      <Text style={styles.smallLabel}>Wholesale price (optional)</Text>
                      <TextInput
                        style={[styles.input, styles.inputCompact]}
                        placeholder="Product price"
                        placeholderTextColor="#94A3B8"
                        value={variant.b2b_price}
                        onChangeText={(t) => update(index, { b2b_price: t })}
                        keyboardType="decimal-pad"
                      />
                    </View>
                  )}
                </View>
              )}
              {showWholesale && (
                <View style={{ marginTop: 8 }}>
                  <Text style={styles.smallLabel}>
                    Own wholesale price levels (optional — otherwise the product&apos;s levels apply)
                  </Text>
                  <TierEditor
                    compact
                    tiers={variant.tiers}
                    onChange={(tiers) => update(index, { tiers })}
                  />
                </View>
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const createStyles = (Colors: Palette) => StyleSheet.create({
  modeList: { gap: 8, marginBottom: 6 },
  modeOption: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: Colors.background.primary,
    borderWidth: 1.5, borderColor: Colors.border.medium,
    borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12,
  },
  modeOptionActive: { borderColor: Colors.secondary, backgroundColor: Colors.secondary + '12' },
  radio: {
    width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: Colors.border.medium,
    alignItems: 'center', justifyContent: 'center',
  },
  radioActive: { borderColor: Colors.secondary },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.secondary },
  modeTitle: { fontSize: 14, fontWeight: '700', color: Colors.text.primary },
  modeTitleActive: { color: Colors.secondary },
  modeSub: { fontSize: 11, color: Colors.text.tertiary, marginTop: 1 },
  label: { fontSize: 13, fontWeight: '700', color: Colors.text.primary, marginBottom: 2 },
  smallLabel: { fontSize: 11, fontWeight: '600', color: Colors.text.tertiary, marginBottom: 4 },
  hint: { fontSize: 11, color: Colors.text.tertiary },
  input: {
    backgroundColor: Colors.background.primary, borderWidth: 1.5, borderColor: Colors.border.medium,
    borderRadius: 10, paddingVertical: 11, paddingHorizontal: 13,
    fontSize: 14, color: Colors.text.primary,
  },
  inputCompact: { paddingVertical: 8, paddingHorizontal: 10, fontSize: 13 },
  tierRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  removeBtn: {
    width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: Colors.border.medium, backgroundColor: Colors.background.primary,
  },
  addRowBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, alignSelf: 'flex-start' },
  addRowBtnText: { fontSize: 13, fontWeight: '700', color: Colors.secondary },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  variantCard: {
    marginTop: 10, padding: 12, borderRadius: 12,
    borderWidth: 1, borderColor: Colors.border.medium, backgroundColor: Colors.background.primary,
  },
  variantName: { fontSize: 14, fontWeight: '800', color: Colors.text.primary, marginBottom: 8 },
  pairRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
});
