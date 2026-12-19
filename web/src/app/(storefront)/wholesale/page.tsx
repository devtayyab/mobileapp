import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { homeForRole } from '@/lib/roles';
import { BusinessUpgradeForm } from '@/components/profile/BusinessUpgradeForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Register a Business Account — SATHUN GLOBAL',
};

/**
 * Where the wholesale banners send a signed-in retail customer: wholesale
 * pricing needs a business account, so they register their company here.
 * Guests are sent to sign in first by the middleware.
 */
export default async function WholesalePage() {
  const { profile } = await requireRole(['customer', 'b2b', 'supplier', 'admin']);

  // Already a business buyer -> straight to the catalog; sellers and admins
  // have nothing to upgrade.
  if (profile.role === 'b2b') redirect('/shop');
  if (profile.role !== 'customer') redirect(homeForRole(profile.role));

  return (
    <BusinessUpgradeForm
      initialCompanyName={profile.company_name ?? ''}
      initialTaxId={profile.tax_id ?? ''}
    />
  );
}
