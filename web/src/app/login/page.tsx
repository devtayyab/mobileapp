'use client';

import { useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Lock, Mail, CheckCircle2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { WEB_ROLES, homeForRole } from '@/lib/roles';
import { AuthCard } from '@/components/auth/AuthCard';
import { Button, Input } from '@/components/ui';
import { useLanguage } from '@/providers/LanguageProvider';

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { language, t } = useLanguage();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const pendingSupplierNote = searchParams.get('pending_supplier')
      ? ' Your supplier account is pending review and approval by the super admin.'
      : '';

    if (searchParams.get('confirm_email')) {
      setSuccess(
        `Account created! We sent a confirmation link to your email — open it to activate your account, then sign in.${pendingSupplierNote}`
      );
    } else if (searchParams.get('confirmed')) {
      setSuccess('Your email is confirmed. You can sign in now.');
    } else if (searchParams.get('pending_supplier')) {
      setSuccess('Supplier account created! Your account is pending review and approval by the super admin.');
    }
  }, [searchParams]);

  const redirectAfterLogin = async (userId: string) => {
    const supabase = createClient();
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .single();

    if (!profile || !WEB_ROLES.includes(profile.role)) {
      await supabase.auth.signOut();
      setError('This account type cannot access the web app yet.');
      setLoading(false);
      return;
    }

    const next = searchParams.get('next');
    const safeNext = next && /^\/(?![/\\])/.test(next) ? next : homeForRole(profile.role);
    router.push(safeNext);
    router.refresh();
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccess(null);

    const supabase = createClient();
    const { data, error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (signInError || !data.user) {
      setError(signInError?.message ?? 'Login failed');
      setLoading(false);
      return;
    }

    await redirectAfterLogin(data.user.id);
  };

  return (
    <AuthCard
      title={language.code === 'el' ? 'Καλώς ήρθατε' : (t.welcomeBack ?? 'Welcome back')}
      subtitle={language.code === 'el' ? 'Συνδεθείτε στον λογαριασμό σας' : (t.loginSubtitle ?? 'Sign in to your account')}
      footer={
        <span className="text-content-tertiary">
          Don&apos;t have an account?{' '}
          <Link href="/register" className="font-bold text-secondary hover:underline">
            Create one
          </Link>
        </span>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl bg-error-light/40 px-3.5 py-2.5 text-xs font-medium text-error-dark">
            {error}
          </div>
        )}

        {success && (
          <div className="flex items-center gap-2 rounded-xl bg-success/15 px-3.5 py-2.5 text-xs font-bold text-success">
            <CheckCircle2 size={16} className="shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          <Input
            label="Email Address"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            icon={<Mail size={18} />}
            placeholder="you@example.com"
          />

          <Input
            label="Password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            icon={<Lock size={18} />}
            placeholder="••••••••"
          />

          <div className="text-right">
            <Link
              href="/forgot-password"
              className="text-xs font-semibold text-content-tertiary hover:text-content-primary"
            >
              Forgot password?
            </Link>
          </div>

          <Button
            type="submit"
            fullWidth
            loading={loading}
            className="notranslate"
            translate="no"
          >
            {loading
              ? (language.code === 'el' ? 'Σύνδεση…' : 'Signing in…')
              : (language.code === 'el' ? 'Σύνδεση' : 'Sign in')}
          </Button>
        </form>

        <Link
          href="/"
          className="block text-center text-sm font-semibold text-content-tertiary hover:text-content-primary pt-1"
        >
          Browse as guest
        </Link>
      </div>
    </AuthCard>
  );
}
