import { Truck } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { EmptyState } from '@/components/ui';
import {
  ShippingRatesTable,
  type CountryShippingRate,
} from '@/components/supplier/ShippingRatesTable';
import { ShippingDestinationsCard } from '@/components/supplier/ShippingDestinationsCard';

export const dynamic = 'force-dynamic';

/**
 * Port of mobile `app/supplier/shipping-rates.tsx`.
 *
 * Lists every active `countries` row joined against the supplier's own
 * `supplier_shipping_rates` rows, so unconfigured destinations are visible and
 * priceable. Columns are `shipping_charge` + `delivery_time_days` + `is_active`.
 * Above the rates sits the destinations card (worldwide vs selected countries).
 */
export default async function SupplierShippingRatesPage() {
  const { user } = await requireRole(['supplier', 'admin']);
  const supabase = await createClient();

  const { data: supplier } = await supabase
    .from('suppliers')
    .select('id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (!supplier) {
    return (
      <div className="space-y-5">
        <Header />
        <EmptyState
          icon={<Truck size={26} />}
          title="No supplier profile found"
          message="Add a product first to initialize your supplier profile."
        />
      </div>
    );
  }

  const [{ data: countries }, { data: rateRows }, scopeRes] = await Promise.all([
    // `countries.is_active` is `boolean DEFAULT true` with no NOT NULL, so a
    // NULL row is active-by-default — `.eq(true)` would hide a destination the
    // supplier still needs to price.
    supabase
      .from('countries')
      .select('id, name, code')
      .not('is_active', 'is', false)
      .order('name'),
    supabase
      .from('supplier_shipping_rates')
      .select('id, country_id, shipping_charge, delivery_time_days, is_active')
      .eq('supplier_id', supplier.id),
    // Separate from the profile lookup above on purpose: until migration
    // 20261207000000 is applied these columns do not exist, and that must not
    // take the whole page down — the card just reports itself unavailable.
    supabase
      .from('suppliers')
      .select('ships_worldwide, ship_to_country_ids')
      .eq('id', supplier.id)
      .maybeSingle(),
  ]);

  const scope = scopeRes.error ? null : scopeRes.data;

  const byCountry = new Map((rateRows ?? []).map((r) => [r.country_id, r]));

  const rates: CountryShippingRate[] = (countries ?? []).map((country) => {
    const existing = byCountry.get(country.id);

    return {
      countryId: country.id,
      countryName: country.name,
      countryCode: country.code,
      rateId: existing?.id ?? null,
      shippingCharge: existing ? Number(existing.shipping_charge) : null,
      deliveryTimeDays: existing?.delivery_time_days ?? null,
      isActive: existing?.is_active ?? false,
    };
  });

  return (
    <div className="space-y-5">
      <Header />
      <ShippingDestinationsCard
        supplierId={supplier.id}
        countries={(countries ?? []).map((c) => ({ id: c.id, name: c.name, code: c.code }))}
        available={scope != null}
        initialShipsWorldwide={scope?.ships_worldwide !== false}
        initialCountryIds={scope?.ship_to_country_ids ?? []}
      />
      <ShippingRatesTable supplierId={supplier.id} rates={rates} />
    </div>
  );
}

function Header() {
  return (
    <div>
      <h1 className="text-6xl font-extrabold tracking-[-0.5px] text-content-primary">
        Shipping Rates
      </h1>
      <p className="mt-0.5 text-md text-content-tertiary">
        Where you ship, per-country charges and estimated delivery times
      </p>
    </div>
  );
}
