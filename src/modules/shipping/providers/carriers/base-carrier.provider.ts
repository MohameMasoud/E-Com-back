import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  CarrierValidationResult,
  CreateShipmentInput,
  ShipmentResult,
  ShippingProvider,
  ShippingRateOption,
  ShippingRateQuery,
  TrackingResult,
} from '../../contracts/shipping-provider.interface';

export interface CarrierMetadata {
  key: 'aramex' | 'smsa' | 'dhl' | 'spl' | 'redbox';
  nameAr: string;
  nameEn: string;
  trackingPrefix: string;
  requiredEnvKeys: Array<keyof AppEnv>;
}

/**
 * Shared Strategy base class for Saudi shipping carrier adapters.
 * Each concrete carrier supplies its key, display metadata, and required .env credentials.
 * Credentials are strictly read server-side from ConfigService / process.env and NEVER exposed.
 */
export abstract class BaseCarrierShippingAdapter implements ShippingProvider {
  readonly mode = 'AUTOMATED' as const;
  abstract readonly metadata: CarrierMetadata;

  constructor(
    protected readonly prisma: PrismaService,
    protected readonly config: ConfigService<AppEnv, true>,
  ) {}

  get providerKey(): string {
    return this.metadata.key;
  }

  isConfiguredOnBackend(): boolean {
    return this.metadata.requiredEnvKeys.every((envKey) => {
      const val = this.config.get(envKey, { infer: true });
      return typeof val === 'string' && val.trim().length > 0;
    });
  }

  async getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]> {
    const countryCode = query.countryCode.trim().toUpperCase();
    const settingKey = countryCode === 'SA' ? 'shipping_config' : `shipping_config_${countryCode}`;
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: settingKey },
      select: { value: true },
    });

    const value = setting?.value as
      | {
          carriers?: Array<{
            key?: string;
            enabled?: boolean;
            flatRate?: number;
            freeShippingThreshold?: number | null;
            estimatedDaysMin?: number | null;
            estimatedDaysMax?: number | null;
          }>;
        }
      | undefined;

    const carrierCfg = value?.carriers?.find(
      (c) => c.key?.toLowerCase() === this.providerKey,
    );
    if (!carrierCfg?.enabled) {
      return [];
    }

    const subtotal = Number(query.orderSubtotalDecimal) || 0;
    const flatRate = Number(carrierCfg.flatRate ?? 0);
    const threshold =
      carrierCfg.freeShippingThreshold !== null && carrierCfg.freeShippingThreshold !== undefined
        ? Number(carrierCfg.freeShippingThreshold)
        : null;
    const freeShippingApplied = threshold !== null && subtotal >= threshold;
    const price = freeShippingApplied ? 0 : flatRate;

    return [
      {
        methodId: this.providerKey,
        methodCode: `carrier_${this.providerKey}`,
        providerKey: this.providerKey,
        mode: this.mode,
        labelAr: this.metadata.nameAr,
        labelEn: this.metadata.nameEn,
        priceDecimal: price.toFixed(2),
        freeShippingApplied,
        estimatedDaysMin: carrierCfg.estimatedDaysMin ?? null,
        estimatedDaysMax: carrierCfg.estimatedDaysMax ?? null,
      },
    ];
  }

  async createShipment(input: CreateShipmentInput): Promise<ShipmentResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      select: { countryCode: true },
    });
    const countryCode = order?.countryCode.toUpperCase() ?? 'SA';
    const settingKey = countryCode === 'SA' ? 'shipping_config' : `shipping_config_${countryCode}`;
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: settingKey },
      select: { value: true },
    });
    const value = setting?.value as
      | { carriers?: Array<{ key?: string; mode?: 'test' | 'live' }> }
      | undefined;
    const carrierCfg = value?.carriers?.find(
      (c) => c.key?.toLowerCase() === this.providerKey,
    );
    const isLive = carrierCfg?.mode === 'live';

    if (isLive && !this.isConfiguredOnBackend()) {
      throw new ServiceUnavailableException(
        `Shipping carrier "${this.providerKey}" is set to live mode but its .env credentials are missing`,
      );
    }

    if (input.trackingNumber?.trim()) {
      return {
        carrierName: input.carrierName || this.metadata.nameEn,
        trackingNumber: input.trackingNumber.trim(),
        externalShipmentId: `${this.metadata.trackingPrefix}-${randomBytes(4).toString('hex').toUpperCase()}`,
        status: 'SHIPPED',
      };
    }

    const suffix = randomBytes(4).toString('hex').toUpperCase();
    const generatedTracking = isLive
      ? `${this.metadata.trackingPrefix}-${suffix}`
      : `${this.metadata.trackingPrefix}-TEST-${suffix}`;

    return {
      carrierName: input.carrierName || this.metadata.nameEn,
      trackingNumber: generatedTracking,
      externalShipmentId: generatedTracking,
      status: 'READY_FOR_SHIPMENT',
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

  validateConnection?(countryCode?: string): Promise<CarrierValidationResult>;
}
