'use client';

/**
 * Where the supplier ships: worldwide, or only to selected countries.
 *
 * Writes `suppliers.ships_worldwide` + `suppliers.ship_to_country_ids`
 * (migration 20261207000000). Regions are only a shortcut for ticking every
 * country of a region at once — the saved value is always a list of countries.
 * Checkout refuses an order to a destination the supplier does not ship to.
 */

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Globe, MapPin } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/cn';
import { Button, SearchInput } from '@/components/ui';
import { useToast } from '@/providers/ToastProvider';
import {
  SHIPPING_REGIONS,
  regionOfCountry,
  type ShippingRegionKey,
} from '@shared/constants/ShippingRegions';

export type DestinationCountry = { id: string; name: string; code: string };

export function ShippingDestinationsCard({
  supplierId,
  countries,
  initialShipsWorldwide,
  initialCountryIds,
  available,
}: {
  supplierId: string;
  countries: DestinationCountry[];
  initialShipsWorldwide: boolean;
  initialCountryIds: string[];
  /** false when the database columns are missing (migration not applied yet). */
  available: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();

  const [worldwide, setWorldwide] = useState(initialShipsWorldwide);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialCountryIds));
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Only regions that have at least one active country, with their ids. */
  const regions = useMemo(() => {
    const byRegion = new Map<ShippingRegionKey, string[]>();
    for (const country of countries) {
      const region = regionOfCountry(country.code);
      if (!region) continue;
      byRegion.set(region, [...(byRegion.get(region) ?? []), country.id]);
    }
    return SHIPPING_REGIONS.filter((r) => byRegion.has(r.key)).map((r) => ({
      ...r,
      ids: byRegion.get(r.key) as string[],
    }));
  }, [countries]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return countries;
    return countries.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [countries, search]);

  const dirty =
    worldwide !== initialShipsWorldwide ||
    selected.size !== initialCountryIds.length ||
    initialCountryIds.some((id) => !selected.has(id));

  const toggleCountry = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Ticks the whole region, or clears it when it is already fully ticked. */
  const toggleRegion = (ids: string[]) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const allOn = ids.every((id) => next.has(id));
      ids.forEach((id) => (allOn ? next.delete(id) : next.add(id)));
      return next;
    });
  };

  const save = async () => {
    if (!worldwide && selected.size === 0) {
      setError('Select at least one country, or switch to Worldwide.');
      return;
    }

    setSaving(true);
    setError(null);

    const supabase = createClient();
    // `.select('id')` so a write that row-level security filtered to zero rows
    // (no error is raised for that) is not reported as a success.
    const { data, error: writeError } = await supabase
      .from('suppliers')
      .update({ ships_worldwide: worldwide, ship_to_country_ids: Array.from(selected) })
      .eq('id', supplierId)
      .select('id');

    setSaving(false);

    if (writeError || !data || data.length === 0) {
      const message = writeError?.message ?? 'The change was not saved. Please try again.';
      setError(message);
      toast({ title: 'Could not save destinations', message, kind: 'error' });
      return;
    }

    toast({
      title: 'Shipping destinations saved',
      message: worldwide
        ? 'You ship worldwide.'
        : `You ship to ${selected.size} ${selected.size === 1 ? 'country' : 'countries'}.`,
      kind: 'success',
    });
    router.refresh();
  };

  return (
    <section className="space-y-4 rounded-2xl border border-edge bg-surface p-4">
      <div>
        <h2 className="text-xl font-extrabold text-content-primary">Shipping destinations</h2>
        <p className="mt-0.5 text-base text-content-tertiary">
          Choose where you deliver. Buyers cannot order your products to a country you do not ship
          to.
        </p>
      </div>

      {!available ? (
        <p className="rounded-xl bg-surface-tint px-3.5 py-3 text-base text-content-secondary">
          This setting is not available yet — the database update for shipping destinations has not
          been applied. You currently ship to every country.
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <ModeOption
              active={worldwide}
              onClick={() => setWorldwide(true)}
              icon={<Globe size={18} />}
              title="Worldwide"
              description="Ship to every country on the platform"
            />
            <ModeOption
              active={!worldwide}
              onClick={() => setWorldwide(false)}
              icon={<MapPin size={18} />}
              title="Selected regions / countries"
              description="Ship only to the countries you tick below"
            />
          </div>

          {!worldwide && (
            <div className="space-y-3">
              {regions.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-content-tertiary">Regions:</span>
                  {regions.map((region) => {
                    const on = region.ids.filter((id) => selected.has(id)).length;
                    const all = on === region.ids.length;

                    return (
                      <button
                        key={region.key}
                        type="button"
                        aria-pressed={all}
                        onClick={() => toggleRegion(region.ids)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-bold transition-colors',
                          all
                            ? 'border-primary bg-primary text-white'
                            : on > 0
                              ? 'border-primary bg-surface-tint text-primary'
                              : 'border-edge bg-surface text-content-secondary hover:bg-surface-page'
                        )}
                      >
                        {all && <Check size={13} />}
                        {region.label}
                        <span className="font-semibold opacity-80">
                          {on}/{region.ids.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Search countries…"
                  className="w-full sm:w-72"
                />
                <span className="text-sm font-bold text-content-secondary">
                  {selected.size} of {countries.length} selected
                </span>
                <button
                  type="button"
                  className="text-sm font-bold text-primary hover:underline"
                  onClick={() => setSelected(new Set(countries.map((c) => c.id)))}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="text-sm font-bold text-content-tertiary hover:underline"
                  onClick={() => setSelected(new Set())}
                >
                  Clear
                </button>
              </div>

              {visible.length === 0 ? (
                <p className="text-base italic text-content-tertiary">
                  No countries match your search.
                </p>
              ) : (
                <ul className="grid max-h-72 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                  {visible.map((country) => {
                    const checked = selected.has(country.id);

                    return (
                      <li key={country.id}>
                        <label
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors',
                            checked
                              ? 'border-primary bg-surface-tint'
                              : 'border-edge hover:bg-surface-page'
                          )}
                        >
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0 accent-primary"
                            checked={checked}
                            onChange={() => toggleCountry(country.id)}
                          />
                          <span className="min-w-0 flex-1 truncate text-base font-semibold text-content-primary">
                            {country.name}
                          </span>
                          <span className="shrink-0 text-xs font-bold text-content-tertiary">
                            {country.code}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {error && <p className="text-base font-bold text-error">{error}</p>}

          <div className="flex justify-end">
            <Button loading={saving} disabled={!dirty} onClick={() => void save()}>
              Save destinations
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function ModeOption({
  active,
  onClick,
  icon,
  title,
  description,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        'flex items-center gap-3 rounded-xl border-[1.5px] p-3.5 text-left transition-colors',
        active ? 'border-primary bg-surface-tint' : 'border-edge hover:bg-surface-page'
      )}
    >
      <span
        className={cn(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
          active ? 'bg-primary text-white' : 'bg-surface-page text-content-tertiary'
        )}
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-lg font-bold text-content-primary">{title}</span>
        <span className="mt-0.5 block text-sm text-content-tertiary">{description}</span>
      </span>
    </button>
  );
}
