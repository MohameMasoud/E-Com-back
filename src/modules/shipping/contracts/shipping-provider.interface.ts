import type { ShippingMode, ShippingStatus } from '@prisma/client';

export interface ShippingRateQuery {
  countryCode: string;
  region?: string;
  city: string;
  orderSubtotalDecimal: string;
  currencyCode: string;
}

export interface ShippingRateOption {
  methodId: string;
  methodCode: string;
  providerKey: string;
  mode: ShippingMode;
  labelAr: string;
  labelEn: string;
  priceDecimal: string;
  freeShippingApplied: boolean;
  estimatedDaysMin?: number | null;
  estimatedDaysMax?: number | null;
}

export interface CreateShipmentInput {
  orderId: string;
  methodId?: string;
  carrierName: string;
  trackingNumber?: string;
  deliveryNotes?: string;
}

export interface ShipmentResult {
  externalShipmentId?: string;
  carrierName: string;
  trackingNumber?: string;
  status: ShippingStatus;
}

export interface TrackingResult {
  trackingNumber: string;
  carrierName: string;
  status: ShippingStatus;
  events: Array<{
    status: string;
    location: string | null;
    description: string;
    occurredAt: string;
  }>;
}

/**
 * Provider-agnostic Shipping Contract.
 * Automated carriers (SPL, Aramex, SMSA, DHL, iMile) can implement this later
 * without changing Orders, Checkout, or Payments.
 */
export interface ShippingProvider {
  readonly providerKey: string;
  readonly mode: ShippingMode;
  getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]>;
  createShipment(input: CreateShipmentInput): Promise<ShipmentResult>;
  trackShipment(trackingNumber: string): Promise<TrackingResult | null>;
}
