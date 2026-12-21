/** Shared shapes for the checkout flow (ported from mobile `app/checkout.tsx`). */

export type CheckoutProduct = {
  id: string;
  name: string;
  b2c_price: number | null;
  b2b_price: number | null;
  currency: string;
  supplier_id: string;
  shipping_cost: number | null;
  suppliers: { id: string; business_name: string; user_id: string | null } | null;
};

export type CheckoutCartRow = {
  id: string;
  product_id: string;
  variant_id?: string | null;
  quantity: number;
  products: CheckoutProduct | null;
  product_variants?: { id: string; name: string } | null;
};

/** One shipment package = everything from a single supplier. */
export type SupplierPackage = {
  supplierId: string;
  supplierName: string;
  items: CheckoutCartRow[];
  shippingFee: number;
  deliveryDays: number | null;
  /** true when a `supplier_shipping_rates` row matched the destination country. */
  hasRate: boolean;
  /** false when the supplier does not ship to the chosen destination country. */
  shipsToDestination: boolean;
};

export type ShippingAddress = {
  street: string;
  city: string;
  state: string;
  zipCode: string;
};

export type SupplierRateMap = Record<string, { charge: number; deliveryDays: number | null }>;

import { CURRENCIES } from '@/providers/CurrencyProvider';

/**
 * Format amounts in the given currency code (e.g. charged order amounts).
 * Formats using the matching currency symbol and decimal rules when available.
 */
export function formatAmount(currency: string, amount: number) {
  const found = CURRENCIES.find((c) => c.code.toUpperCase() === (currency ?? '').toUpperCase());
  if (found) {
    return `${found.symbol} ${amount.toLocaleString(undefined, {
      minimumFractionDigits: found.decimals,
      maximumFractionDigits: found.decimals,
    })}`;
  }
  return `${currency} ${amount.toFixed(2)}`;
}
