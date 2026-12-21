'use client';

/**
 * Turns a signed-in retail customer into a business (B2B) buyer.
 *
 * Wholesale prices are only for business accounts, so the storefront's
 * wholesale banners send a signed-in customer here to register their company
 * first. `upgrade_to_business_account` saves the company details and files
 * the request; the account becomes a business account once an admin approves
 * it (migration 20261223).
 */

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Building2, CheckCircle2, Clock, Package } from 'lucide-react';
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
  status = null,
}: {
  initialCompanyName: string;
  initialTaxId: string;
  /** Where an earlier request stands, if there was one. */
  status?: 'pending' | 'rejected' | null;
}) {
  const router = useRouter();
  const { toast } = useToast();

  const [companyName, setCompanyName] = useState(initialCompanyName);
  const [taxId, setTaxId] = useState(initialTaxId);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [requested, setRequested] = useState(status === 'pending');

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
      title: 'Request sent',
      message: 'We will review your business details. Wholesale prices appear once approved.',
      kind: 'success',
    });
    setRequested(true);
    router.refresh();
  };

  if (requested) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">
          Business account
        </h1>
        <section className="space-y-3 rounded-2xl border border-warning bg-warning/10 p-5">
          <p className="flex items-center gap-2 text-lg font-bold text-warning">
            <Clock size={18} />
            Your business account is waiting for approval
          </p>
          <p className="text-md text-content-secondary">
            We have your company details{companyName ? ` (${companyName})` : ''}. Until an
            administrator approves the request your account works as a personal account at retail
            prices. Wholesale prices and wholesale-only products appear as soon as it is approved.
          </p>
          <Link
            href="/shop"
            className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-md font-bold text-white transition-colors hover:bg-primary-dark"
          >
            Continue shopping
          </Link>
        </section>
      </div>
    );
  }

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
          request a business account. An administrator reviews each request; your orders, cart and
          messages stay as they are.
        </p>
        {status === 'rejected' && (
          <p className="rounded-xl border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm font-bold text-error">
            Your previous request was not approved. Please check your company details and send it
            again, or contact support.
          </p>
        )}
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
          Request business account
        </Button>
      </section>
    </form>
  );
}
