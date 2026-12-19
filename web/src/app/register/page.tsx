import type { Metadata } from 'next';
import { RegisterForm } from '@/components/auth/RegisterForm';

export const metadata: Metadata = {
  title: 'Create Account — SATHUN GLOBAL',
};

/** Sign-up — port of mobile `app/(auth)/register.tsx`. */
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string | string[] }>;
}) {
  const { role } = await searchParams;
  const requested = Array.isArray(role) ? role[0] : role;
  // e.g. the wholesale banners link to /register?role=b2b
  const initialRole =
    requested === 'b2b' || requested === 'supplier' || requested === 'customer'
      ? requested
      : undefined;

  return <RegisterForm initialRole={initialRole} />;
}
