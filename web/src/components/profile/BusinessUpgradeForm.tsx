'use client';

/**
 * Turns a signed-in retail customer into a business (B2B) buyer.
 *
 * Wholesale prices are only for business accounts, so the storefront's
 * wholesale banners send a signed-in customer here to register their company
 * first. The role change itself happens in the `upgrade_to_business_account`
 * database function, which only ever moves customer -> b2b.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Building2, CheckCircle2, Package } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { useToast } from '@/providers/ToastProvider';
import { Button, Input } from '@/components/ui';

const PERKS = [
  'Wholesale prices wherever a supplier has set them',
  'Wholesale minimum order quantities instead of retail ones',
  'Your company and tax / VAT number on your account',
];

export function BusinessUpgradeForm({
  initialCompanyName,
  initialTaxId,
}: {
  initialCompanyName: string;
  initialTaxId: string;
}) {
  const router = useRouter();
  const { toast } = useToast();

  const [companyName, setCompanyName] = useState(initialCompanyName);
  const [taxId, setTaxId] = useState(initialTaxId);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!companyName.trim() || !taxId.trim()) {
      setError('Please enter your company name and tax / VAT number.');
      return;
    }

    setError(null);
    setSaving(true);

    // The generated Database type does not declare this function.
    const supabase = createClient() as unknown as SupabaseClient;
    const { error: rpcError } = await supabase.rpc('upgrade_to_business_account', {
      p_company_name: companyName.trim(),
      p_tax_id: taxId.trim(),
    });

    setSaving(false);

    if (rpcError) {
      setError(rpcError.message || 'We could not register your business account. Please try again.');
      return;
    }

    toast({
      title: 'Business account active',
      message: 'You now see wholesale prices across the marketplace.',
      kind: 'success',
    });
    router.push('/');
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit} className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center gap-3">
        <Link
          href="/"
          aria-label="Back to home"
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-edge text-content-tertiary transition-colors hover:text-content-primary"
        >
          <ArrowLeft size={20} />
        </Link>
        <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">
          Register a business account
        </h1>
      </div>

      <section className="space-y-3 rounded-2xl border border-edge bg-surface p-5">
        <p className="flex items-center gap-2 text-lg font-bold text-content-primary">
          <Package size={18} className="text-primary" />
          Wholesale pricing is for registered businesses
        </p>
        <p className="text-md text-content-tertiary">
          Your account is currently a personal (retail) account. Register your company below to
          switch it to a business account. Your orders, cart and messages stay as they are.
        </p>
        <ul className="space-y-2">
          {PERKS.map((perk) => (
            <li key={perk} className="flex items-start gap-2 text-sm text-content-secondary">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-primary" />
              <span>{perk}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-4 rounded-2xl border border-edge bg-surface p-5">
        <p className="flex items-center gap-2 text-lg font-bold text-content-primary">
          <Building2 size={18} className="text-primary" />
          Business details
        </p>
        <Input
          label="Company name *"
          placeholder="Your registered company name"
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          autoComplete="organization"
        />
        <Input
          label="Tax / VAT number *"
          placeholder="e.g. EL123456789"
          value={taxId}
          onChange={(e) => setTaxId(e.target.value)}
        />

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm font-bold text-error"
          >
            {error}
          </div>
        )}

        <Button type="submit" fullWidth size="lg" loading={saving}>
          Register business account
        </Button>
      </section>
    </form>
  );
}
