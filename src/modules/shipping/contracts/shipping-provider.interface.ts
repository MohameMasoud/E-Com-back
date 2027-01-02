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
  autoCreated?: boolean;
}

export interface ShipmentResult {
  externalShipmentId?: string;
  carrierName: string;
  trackingNumber?: string;
  status: ShippingStatus;
  labelUrl?: string;
  mode?: 'test' | 'live';
  productGroup?: string;
  productType?: string;
  weightKg?: number;
  numberOfPieces?: number;
  warnings?: string[];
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

export interface CarrierValidationResult {
  ok: boolean;
  message: string;
  missingFields?: string[];
}

/**
 * Provider-agnostic Shipping Contract.
 * Automated carriers (Aramex, etc.) implement this without changing Checkout or Payments.
 */
export interface ShippingProvider {
  readonly providerKey: string;
  readonly mode: ShippingMode;
  getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]>;
  createShipment(input: CreateShipmentInput): Promise<ShipmentResult>;
  trackShipment(trackingNumber: string): Promise<TrackingResult | null>;
  validateConnection?(countryCode?: string): Promise<CarrierValidationResult>;
  fetchCities?(countryCode: string, state?: string, nameStartsWith?: string): Promise<unknown>;
  validateAddress?(input: {
    countryCode: string;
    city: string;
    line1: string;
    line2?: string;
    postcode?: string;
  }): Promise<unknown>;
}
