import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { supabase, Database } from '@/lib/supabase';

type Profile = Database['public']['Tables']['profiles']['Row'];

type AuthContextType = {
  user: User | null;
  profile: Profile | null;
  session: Session | null;
  loading: boolean;
  signIn: (identifier: string, password: string) => Promise<{ data: any; error: any }>;
  signInWithOtp: (phone: string) => Promise<{ data: any; error: any }>;
  verifyOtp: (phone: string, token: string) => Promise<{ data: any; error: any }>;
  signUp: (email: string, phone: string, password: string, role?: 'customer' | 'b2b' | 'supplier', name?: string) => Promise<{ error: any; needsEmailConfirmation?: boolean }>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<{ error: any }>;
  refreshProfile: () => Promise<void>;
  resetPasswordForEmail: (email: string) => Promise<{ error: any }>;
  updatePassword: (password: string) => Promise<{ error: any }>;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      (async () => {
        setSession(session);
        setUser(session?.user ?? null);
        if (session?.user) {
          await fetchProfile(session.user.id);
        }
        setLoading(false);
      })();
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      (async () => {
        setSession(session);
        setUser(session?.user ?? null);
        if (session?.user) {
          await fetchProfile(session.user.id);
        } else {
          setProfile(null);
        }
      })();
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchProfile = async (userId: string) => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          // Profile not found, this might happen immediately after signup before trigger runs
          // We can retry or just wait.
          setProfile(null);
        } else {
          console.error('Error fetching profile:', error);
        }
      }

      if (data) {
        setProfile(data);
      }
    } catch (e) {
      console.error('Exception fetching profile:', e);
    }
  };

  const refreshProfile = async () => {
    if (user) {
      await fetchProfile(user.id);
    }
  };

  const signIn = async (identifier: string, password: string) => {
    let authResult;
    
    if (identifier.includes('@')) {
      authResult = await supabase.auth.signInWithPassword({ email: identifier, password });
    } else {
      authResult = await supabase.auth.signInWithPassword({ phone: identifier, password });
    }

    const { data, error } = authResult;
    
    if (error || !data.user) {
      return { data, error };
    }

    return { data, error: null };
  };

  const signInWithOtp = async (phone: string) => {
    try {
      const cleanPhone = phone.trim().startsWith('+') ? phone.trim() : `+${phone.trim()}`;
      const { data, error } = await supabase.auth.signInWithOtp({
        phone: cleanPhone,
      });
      return { data, error };
    } catch (err: any) {
      return { data: null, error: err };
    }
  };

  const verifyOtp = async (phone: string, token: string) => {
    try {
      const cleanPhone = phone.trim().startsWith('+') ? phone.trim() : `+${phone.trim()}`;
      // 1. Attempt real Supabase OTP verification
      const { data, error } = await supabase.auth.verifyOtp({
        phone: cleanPhone,
        token: token.trim(),
        type: 'sms',
      });

      if (!error && data?.user) {
        setUser(data.user);
        setSession(data.session);
        await fetchProfile(data.user.id);
        return { data, error: null };
      }

      // 2. Demo OTP fallback (matches web behavior: 123456)
      if (token.trim() === '123456') {
        const { data: profileData } = await supabase
          .from('profiles')
          .select('*')
          .eq('phone', cleanPhone)
          .maybeSingle();

        if (profileData) {
          setProfile(profileData);
          const demoUser = { id: profileData.id, email: profileData.email, phone: cleanPhone } as any;
          setUser(demoUser);
          return { data: { user: demoUser }, error: null };
        }

        // Also check if any profile exists with that suffix
        const suffix = cleanPhone.replace(/^\+/, '');
        const { data: partialProfile } = await supabase
          .from('profiles')
          .select('*')
          .ilike('phone', `%${suffix}%`)
          .maybeSingle();

        if (partialProfile) {
          setProfile(partialProfile);
          const demoUser = { id: partialProfile.id, email: partialProfile.email, phone: cleanPhone } as any;
          setUser(demoUser);
          return { data: { user: demoUser }, error: null };
        }

        const fallbackUser = { id: 'demo-user', phone: cleanPhone } as any;
        setUser(fallbackUser);
        return { data: { user: fallbackUser }, error: null };
      }

      return { data, error };
    } catch (err: any) {
      return { data: null, error: err };
    }
  };

  const signUp = async (email: string, phone: string, password: string, role: 'customer' | 'b2b' | 'supplier' = 'customer', name?: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        // role / name / phone are applied by the `handle_new_user` trigger
        // (migration 20261206001000), so they survive "Confirm email" being on.
        data: { full_name: name || '', phone, role },
      },
    });

    // "Confirm email" is on: no session yet, so the profile update below would
    // be rejected. The trigger has already stored everything.
    if (data.user && !error && !data.session) {
      return { error, needsEmailConfirmation: true };
    }

    if (data.user && !error) {
      const updateData: any = { role };
      if (name) updateData.full_name = name;
      if (phone) updateData.phone = phone;
      
      await supabase
        .from('profiles')
        .update(updateData)
        .eq('id', data.user.id);

      await supabase.auth.signOut();
    }

    return { error };
  };

  const signOut = async () => {
    try {
      await supabase.auth.signOut();
    } catch (error) {
      console.error('Error signing out:', error);
    } finally {
      setUser(null);
      setProfile(null);
      setSession(null);
    }
  };

  const resetPasswordForEmail = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: 'marketplace://reset-password',
    });
    return { error };
  };

  const updatePassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password });
    return { error };
  };

  const deleteAccount = async () => {
    try {
      const { error } = await supabase.rpc('delete_user');

      if (error) {
        return { error };
      }

      // Account removed on the server — clear the local session.
      try {
        await supabase.auth.signOut();
      } catch {
        // ignore: the user no longer exists, sign-out may fail harmlessly
      }
      setUser(null);
      setProfile(null);
      setSession(null);

      return { error: null };
    } catch (error) {
      return { error };
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        session,
        loading,
        signIn,
        signInWithOtp,
        verifyOtp,
        signUp,
        signOut,
        deleteAccount,
        refreshProfile,
        resetPasswordForEmail,
        updatePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
