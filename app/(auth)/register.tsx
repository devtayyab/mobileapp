import { useState, useMemo } from 'react';
import {
  View, Text, StyleSheet, TextInput, TouchableOpacity, Image,
  Alert, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Dimensions, Modal, FlatList
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, Mail, Lock, Eye, EyeOff, ArrowRight, User, ShoppingBag, Package, Store, ChevronDown, CheckCircle, CheckCircle2, Circle, X } from 'lucide-react-native';
import { useTheme } from '@/contexts/ThemeContext';
import type { Palette } from '@/constants/Colors';
import { countryCodes } from '@/constants/Countries';

const { width } = Dimensions.get('window');

type UserRole = 'customer' | 'b2b' | 'supplier';

export default function RegisterScreen() {
  const Colors = useTheme();
  const styles = useMemo(() => createStyles(Colors), [Colors]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<UserRole>('customer');
  const [loading, setLoading] = useState(false);
  const [countryCode, setCountryCode] = useState('+1');
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const { signUp } = useAuth();
  const router = useRouter();
  const { t } = useLanguage();

  const filteredCountries = useMemo(() => {
    if (!searchQuery.trim()) return countryCodes;
    const q = searchQuery.toLowerCase().trim();
    return countryCodes.filter(
      c => c.name.toLowerCase().includes(q) || c.dial_code.includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const ROLES: Array<{ key: UserRole; title: string; subtitle: string; icon: any; accent: string }> = [
    // Each role matches the visual banner colors (Shop=green, Business=pink, Supplier=blue).
    { key: 'customer', title: 'Buy for myself', subtitle: 'Shop products for personal use', icon: ShoppingBag, accent: '#22C55E' },
    { key: 'b2b', title: 'Buy in bulk', subtitle: 'Wholesale prices for my business, after approval', icon: Package, accent: '#EC4899' },
    { key: 'supplier', title: 'Sell my products', subtitle: 'Open a shop and reach buyers', icon: Store, accent: '#2563EB' },
  ];

  const handleRegister = async () => {
    if (!name.trim()) {
      Alert.alert(t.error, t.nameRequired);
      return;
    }
    if (!email || !phone || !password || !confirmPassword) {
      Alert.alert(t.error, t.fillAllFields);
      return;
    }
    if (password !== confirmPassword) {
      Alert.alert(t.error, t.passwordsDoNotMatch);
      return;
    }
    if (password.length < 6) {
      Alert.alert(t.error, t.passwordLength);
      return;
    }

    setLoading(true);
    const fullPhone = `${countryCode}${phone.replace(/^0+/, '')}`;
    const { error, needsEmailConfirmation } = await signUp(email, fullPhone, password, role, name.trim());
    setLoading(false);

    if (error) {
      Alert.alert(t.registrationFailed, error.message);
    } else if (needsEmailConfirmation) {
      Alert.alert(
        'Check your email',
        'We sent a confirmation link to your email. Open it to activate your account, then sign in.',
        [{ text: 'OK', onPress: () => router.push('/(auth)/login') }]
      );
    } else {
      router.push('/(auth)/login');
    }
  };

  return (
    <SafeAreaView style={styles.container as any}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.topSection}>
          <View style={styles.topBar}>
            <TouchableOpacity style={styles.backBtn} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
              <ArrowLeft size={22} color={Colors.text.primary} />
            </TouchableOpacity>
            <View style={styles.topTitleWrap}>
              <Text style={styles.welcomeTitle}>Create Account</Text>
              <Text style={styles.welcomeSub}>Join our marketplace today</Text>
            </View>
            <View style={{ width: 44 }} />
          </View>
        </View>

        <View style={styles.bannerCard}>
          <Image
            source={require('@/assets/images/signup-banner.jpg')}
            style={styles.bannerImage}
            resizeMode="contain"
          />
        </View>

        <View style={styles.formCard}>
          <View style={styles.roleSection}>
            <Text style={styles.roleSectionTitle}>What do you want to do?</Text>
            <View style={styles.roleList}>
              {ROLES.map(({ key, title, subtitle, icon: Icon, accent }) => {
                const isSelected = role === key;
                return (
                  <TouchableOpacity
                    key={key}
                    style={[
                      styles.roleCard,
                      isSelected && { borderColor: accent, backgroundColor: `${accent}12` },
                    ]}
                    onPress={() => setRole(key)}
                    activeOpacity={0.8}
                  >
                    <View
                      style={[
                        styles.roleIconWrap,
                        isSelected && { backgroundColor: `${accent}20` },
                      ]}
                    >
                      <Icon size={20} color={isSelected ? accent : Colors.text.tertiary} />
                    </View>
                    <View style={styles.roleTextWrap}>
                      <Text style={[styles.roleTitle, isSelected && { color: accent }]}>
                        {title}
                      </Text>
                      <Text style={styles.roleSubtitle}>{subtitle}</Text>
                    </View>
                    <View style={styles.roleRadio}>
                      {isSelected ? (
                        <CheckCircle2 size={22} color={accent} />
                      ) : (
                        <View style={styles.radioCircle} />
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={styles.roleHelperText}>
              You can change this later. Business details are only asked if you choose bulk buying or selling.
            </Text>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>{t.fullName} <Text style={{ color: Colors.secondary }}>*</Text></Text>
            <View style={styles.inputRow}>
              <User size={18} color={Colors.text.tertiary} />
              <TextInput
                style={styles.input}
                placeholder={t.enterFullName}
                placeholderTextColor={Colors.text.tertiary}
                value={name}
                onChangeText={setName}
                autoCapitalize="words"
              />
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>{t.emailAddress === 'Email Address' ? 'Email' : t.emailAddress} <Text style={{ color: Colors.secondary }}>*</Text></Text>
            <View style={styles.inputRow}>
              <Mail size={18} color={Colors.text.tertiary} />
              <TextInput
                style={styles.input}
                placeholder="your@email.com"
                placeholderTextColor={Colors.text.tertiary}
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>
          </View>

          <View style={styles.phoneSectionRow}>
            <View style={styles.codeColumn}>
              <Text style={styles.label}>Code</Text>
              <TouchableOpacity
                style={styles.codeBox}
                onPress={() => setShowCountryPicker(true)}
              >
                <Text style={styles.countrySelectorText}>{countryCode}</Text>
                <ChevronDown size={16} color={Colors.text.tertiary} />
              </TouchableOpacity>
            </View>
            <View style={styles.phoneColumn}>
              <Text style={styles.label}>Phone <Text style={{ color: Colors.secondary }}>*</Text></Text>
              <View style={styles.phoneBox}>
                <TextInput
                  style={styles.input}
                  placeholder="1234567890"
                  placeholderTextColor={Colors.text.tertiary}
                  value={phone}
                  onChangeText={setPhone}
                  keyboardType="phone-pad"
                  autoCapitalize="none"
                />
              </View>
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>{t.password}</Text>
            <View style={styles.inputRow}>
              <Lock size={18} color={Colors.text.tertiary} />
              <TextInput
                style={styles.input}
                placeholder={t.atLeast6Chars}
                placeholderTextColor={Colors.text.tertiary}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
              />
              <TouchableOpacity onPress={() => setShowPassword(!showPassword)} style={styles.eyeBtn}>
                {showPassword ? <EyeOff size={18} color={Colors.text.tertiary} /> : <Eye size={18} color={Colors.text.tertiary} />}
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>{t.confirmPassword}</Text>
            <View style={styles.inputRow}>
              <Lock size={18} color={Colors.text.tertiary} />
              <TextInput
                style={styles.input}
                placeholder={t.reEnterPassword}
                placeholderTextColor={Colors.text.tertiary}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                secureTextEntry={!showPassword}
              />
            </View>
          </View>

          <TouchableOpacity
            style={styles.createBtn}
            onPress={handleRegister}
            disabled={loading}
          >
            <LinearGradient
              colors={Colors.gradients.premium}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.gradientBtn}
            >
              {loading ? (
                <ActivityIndicator color={Colors.text.inverse} />
              ) : (
                <>
                  <Text style={styles.createBtnText}>{t.createAccount}</Text>
                  <ArrowRight size={20} color={Colors.text.inverse} />
                </>
              )}
            </LinearGradient>
          </TouchableOpacity>

          <View style={styles.footer}>
            <Text style={styles.footerText}>{t.alreadyHaveAccount} </Text>
            <TouchableOpacity onPress={() => router.push('/(auth)/login')}>
              <Text style={styles.linkText}>{t.signIn}</Text>
            </TouchableOpacity>
          </View>
        </View>

        <Text style={styles.termsText}>
          {t.termsAgreement}{' '}
          <Text style={styles.termsLink}>{t.termsOfService}</Text>
          {' '}{t.and}{' '}
          <Text style={styles.termsLink}>{t.privacyPolicy}</Text>
        </Text>
        <View style={{ height: 40 }} />
      </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={showCountryPicker} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Country Code</Text>
              <TouchableOpacity onPress={() => { setShowCountryPicker(false); setSearchQuery(''); }}>
                <X size={24} color={Colors.text.primary} />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.searchInput}
              placeholder="Search country or code..."
              placeholderTextColor={Colors.text.tertiary}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            <FlatList
              data={filteredCountries}
              keyExtractor={c => c.code}
              renderItem={({ item }) => (
                <TouchableOpacity 
                  style={styles.countryRow} 
                  onPress={() => {
                    setCountryCode(item.dial_code);
                    setShowCountryPicker(false);
                    setSearchQuery('');
                  }}
                >
                  <Text style={styles.countryRowText}>
                    {item.flag ? `${item.flag}  ` : ''}{item.name} ({item.dial_code})
                  </Text>
                  {countryCode === item.dial_code && <CheckCircle size={20} color={Colors.secondary} />}
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (Colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background.primary },
  scrollContent: { flexGrow: 1 },
  topSection: {
    paddingTop: 10,
    paddingBottom: 12,
    paddingHorizontal: 20,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topTitleWrap: {
    flex: 1,
    alignItems: 'center',
  },
  backBtn: {
    width: 44, height: 44, borderRadius: 14,
    backgroundColor: Colors.background.secondary,
    justifyContent: 'center', alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.border.medium,
  },
  bannerCard: {
    marginHorizontal: 20,
    marginBottom: 14,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#F4F8FF',
    borderWidth: 1,
    borderColor: Colors.border.medium,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 14,
    elevation: 6,
  },
  bannerImage: {
    width: '100%',
    height: undefined,
    aspectRatio: 935 / 1024,
  },
  topContent: { alignItems: 'center', gap: 6 },
  iconWrap: {
    width: 50, height: 50, borderRadius: 16,
    backgroundColor: 'rgba(0, 168, 107, 0.1)',
    justifyContent: 'center', alignItems: 'center',
    marginBottom: 6,
  },
  welcomeTitle: { fontSize: 22, fontWeight: '800', color: Colors.text.primary, letterSpacing: -0.6 },
  welcomeSub: { fontSize: 13, color: Colors.text.tertiary, textAlign: 'center' },
  formCard: {
    backgroundColor: Colors.background.secondary,
    marginHorizontal: 20,
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: Colors.border.medium,
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.3,
    shadowRadius: 20,
    elevation: 10,
  },
  roleSection: { gap: 10 },
  roleSectionTitle: { fontSize: 16, fontWeight: '700', color: Colors.text.primary, marginBottom: 4 },
  roleList: { gap: 10 },
  roleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: Colors.border.medium,
    backgroundColor: Colors.background.primary,
    gap: 12,
  },
  roleCardSelected: {
    borderColor: '#22C55E',
    backgroundColor: 'rgba(34, 197, 94, 0.05)',
  },
  roleIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: Colors.background.secondary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  roleIconWrapSelected: {
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
  },
  roleTextWrap: { flex: 1, gap: 2 },
  roleTitle: { fontSize: 15, fontWeight: '700', color: Colors.text.primary },
  roleTitleSelected: { color: '#22C55E' },
  roleSubtitle: { fontSize: 12, color: Colors.text.tertiary },
  roleRadio: { marginLeft: 4, justifyContent: 'center', alignItems: 'center' },
  radioCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: Colors.text.tertiary,
  },
  roleHelperText: {
    fontSize: 12,
    color: Colors.text.tertiary,
    marginTop: 2,
    lineHeight: 18,
  },
  phoneSectionRow: { flexDirection: 'row', gap: 10 },
  codeColumn: { width: 90, gap: 6 },
  codeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.background.primary,
    borderRadius: 14,
    paddingHorizontal: 12,
    height: 50,
    borderWidth: 1.5,
    borderColor: Colors.border.medium,
  },
  phoneColumn: { flex: 1, gap: 6 },
  phoneBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.background.primary,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 50,
    borderWidth: 1.5,
    borderColor: Colors.border.medium,
  },
  inputGroup: { gap: 6 },
  label: { fontSize: 14, fontWeight: '700', color: Colors.text.primary },
  inputRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: Colors.background.primary, borderRadius: 14,
    paddingHorizontal: 14, height: 50,
    borderWidth: 1.5, borderColor: Colors.border.medium,
  },
  input: { flex: 1, fontSize: 14, color: Colors.text.secondary, paddingVertical: 0 },
  eyeBtn: { padding: 4 },
  createBtn: {
    height: 48,
    borderRadius: 14,
    overflow: 'hidden',
    marginTop: 6,
    shadowColor: Colors.secondary,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3,
    shadowRadius: 15,
    elevation: 8,
  },
  gradientBtn: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  createBtnText: { color: Colors.text.inverse, fontSize: 16, fontWeight: '700' },
  footer: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginTop: 6 },
  footerText: { fontSize: 14, color: Colors.text.tertiary },
  linkText: { fontSize: 14, color: Colors.secondary, fontWeight: '700' },
  termsText: {
    fontSize: 12, color: Colors.text.tertiary, textAlign: 'center',
    paddingHorizontal: 20, marginTop: 12, lineHeight: 18,
  },
  termsLink: { color: Colors.secondary, fontWeight: '600' },
  countrySelector: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 14, paddingVertical: 10,
    backgroundColor: 'transparent',
  },
  countrySelectorText: { fontSize: 14, color: Colors.text.secondary, fontWeight: '600' },
  verticalDivider: { width: 1, height: '60%', backgroundColor: Colors.border.medium },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalContent: { backgroundColor: Colors.background.primary, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, maxHeight: '80%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 20, fontWeight: '800', color: Colors.text.primary },
  countryRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: Colors.border.light },
  countryRowText: { fontSize: 16, color: Colors.text.secondary },
  searchInput: {
    backgroundColor: Colors.background.secondary,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: Colors.text.primary,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: Colors.border.medium,
  },
});

