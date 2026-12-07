/**
 * Shipping destinations — shared by the mobile app and the web app
 * (`@shared/constants/ShippingRegions`).
 *
 * A supplier either ships worldwide or only to a chosen list of countries
 * (`suppliers.ships_worldwide` / `suppliers.ship_to_country_ids`, migration
 * 20261207000000). Regions exist only as a shortcut for ticking many countries
 * at once in the supplier's settings; nothing is stored per region.
 */

export type ShippingRegionKey =
  | 'europe'
  | 'asia'
  | 'middle_east'
  | 'africa'
  | 'north_america'
  | 'south_america'
  | 'oceania';

export const SHIPPING_REGIONS: { key: ShippingRegionKey; label: string }[] = [
  { key: 'europe', label: 'Europe' },
  { key: 'asia', label: 'Asia' },
  { key: 'middle_east', label: 'Middle East' },
  { key: 'africa', label: 'Africa' },
  { key: 'north_america', label: 'North America' },
  { key: 'south_america', label: 'South America' },
  { key: 'oceania', label: 'Oceania' },
];

/** ISO 3166-1 alpha-2 codes per region. */
const REGION_CODES: Record<ShippingRegionKey, string> = {
  europe:
    'AL AD AT BY BE BA BG HR CY CZ DK EE FO FI FR DE GI GR GL HU IS IE IT XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA',
  asia:
    'AF AM AZ BD BT BN KH CN GE HK IN ID JP KZ KG LA MO MY MV MN MM NP KP KR PK PH SG LK TW TJ TH TL TM UZ VN',
  middle_east: 'BH EG IR IQ IL JO KW LB OM PS QA SA SY TR AE YE',
  africa:
    'DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW',
  north_america:
    'AG BS BB BZ BM CA KY CR CU DM DO SV GD GT HT HN JM MX NI PA PR KN LC VC TT US VI',
  south_america: 'AR BO BR CL CO EC GY PY PE SR UY VE',
  oceania: 'AS AU FJ GU KI MH FM NR NZ PW PG WS SB TO TV VU',
};

const REGION_BY_CODE: Record<string, ShippingRegionKey> = {};
(Object.keys(REGION_CODES) as ShippingRegionKey[]).forEach((region) => {
  REGION_CODES[region].split(' ').forEach((code) => {
    REGION_BY_CODE[code] = region;
  });
});

/** Region of a country by its ISO code, or null when it is not mapped. */
export function regionOfCountry(code: string | null | undefined): ShippingRegionKey | null {
  if (!code) return null;
  return REGION_BY_CODE[code.trim().toUpperCase()] ?? null;
}

export type SupplierShippingScope = {
  ships_worldwide?: boolean | null;
  ship_to_country_ids?: string[] | null;
};

/**
 * Does this supplier ship to the given `countries.id`?
 *
 * Unknown settings (no row, or the columns are not there yet) count as
 * worldwide, which is how every supplier behaved before the setting existed.
 */
export function supplierShipsTo(
  scope: SupplierShippingScope | null | undefined,
  countryId: string | null | undefined
): boolean {
  if (!scope || scope.ships_worldwide !== false) return true;
  if (!countryId) return true;
  return (scope.ship_to_country_ids ?? []).includes(countryId);
}
