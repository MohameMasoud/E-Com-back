import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  CreateShipmentInput,
  ShipmentResult,
  ShippingProvider,
  ShippingRateOption,
  ShippingRateQuery,
  TrackingResult,
} from '../../contracts/shipping-provider.interface';

/**
 * Manual Shipping Provider — full v1 shipping implementation.
 * Reads merchant-configured zones, cities/regions, flat rates, and free-shipping thresholds.
 */
@Injectable()
export class ManualShippingProvider implements ShippingProvider {
  readonly providerKey = 'manual';
  readonly mode = 'MANUAL' as const;

  constructor(private readonly prisma: PrismaService) {}

  async getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]> {
    const subtotal = new Prisma.Decimal(query.orderSubtotalDecimal);
    const normalizedCity = query.city.trim().toLowerCase();
    const normalizedRegion = query.region?.trim().toLowerCase();

    const zones = await this.prisma.shippingZone.findMany({
      where: { countryCode: query.countryCode.toUpperCase(), isActive: true },
      include: {
        rates: {
          where: {
            isActive: true,
            method: { isActive: true, providerKey: this.providerKey },
          },
          include: { method: true },
        },
      },
    });

    const options: ShippingRateOption[] = [];

    for (const zone of zones) {
      const regionList = Array.isArray(zone.regions)
        ? (zone.regions as string[]).map((r) => r.trim().toLowerCase())
        : [];
      const matchesAll = regionList.includes('*');
      const matchesCity = regionList.includes(normalizedCity);
      const matchesRegion = normalizedRegion ? regionList.includes(normalizedRegion) : false;

      if (!matchesAll && !matchesCity && !matchesRegion) {
        continue;
      }

      for (const rate of zone.rates) {
        const freeThreshold = rate.freeShippingThreshold;
        const freeShippingApplied =
          freeThreshold !== null && subtotal.gte(freeThreshold);
        const price = freeShippingApplied ? new Prisma.Decimal(0) : rate.flatRate;

        options.push({
          methodId: rate.method.id,
          methodCode: rate.method.code,
          providerKey: this.providerKey,
          mode: rate.method.mode,
          labelAr: rate.method.nameAr,
          labelEn: rate.method.nameEn,
          priceDecimal: price.toFixed(2),
          freeShippingApplied,
          estimatedDaysMin: rate.estimatedDaysMin,
          estimatedDaysMax: rate.estimatedDaysMax,
        });
      }
    }

    return options;
  }

  async createShipment(input: CreateShipmentInput): Promise<ShipmentResult> {
    return {
      carrierName: input.carrierName,
      trackingNumber: input.trackingNumber,
      status: input.trackingNumber ? 'SHIPPED' : 'READY_FOR_SHIPMENT',
    };
  }

  async trackShipment(trackingNumber: string): Promise<TrackingResult | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: { trackingNumber },
      include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
    });
    if (!shipment || !shipment.trackingNumber) return null;

    return {
      trackingNumber: shipment.trackingNumber,
      carrierName: shipment.carrierName,
      status: shipment.status,
      events: shipment.trackingEvents.map((e) => ({
        status: e.status,
        location: e.location,
        description: e.description,
        occurredAt: e.occurredAt.toISOString(),
      })),
    };
  }
}
