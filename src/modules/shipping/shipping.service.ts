import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, ShippingStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { ShippingRateOption, ShippingRateQuery, TrackingResult } from './contracts/shipping-provider.interface';
import { ShippingProviderRegistry } from './registry/shipping-provider.registry';

const ALLOWED_SHIPPING_TRANSITIONS: Record<ShippingStatus, ShippingStatus[]> = {
  NOT_SHIPPED: ['READY_FOR_SHIPMENT', 'SHIPPED'],
  READY_FOR_SHIPMENT: ['SHIPPED', 'DELIVERY_FAILED'],
  SHIPPED: ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNED'],
  IN_TRANSIT: ['OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED', 'RETURNED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'RETURNED', 'SHIPPED'],
  DELIVERED: ['RETURNED'],
  RETURNED: [],
};

/**
 * Independent Shipping Service.
 * Zero dependency on PaymentsModule; communicates with Orders strictly via shippingStatus and orderId.
 */
@Injectable()
export class ShippingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ShippingProviderRegistry,
  ) {}

  async calculateRates(query: ShippingRateQuery): Promise<ShippingRateOption[]> {
    const country = await this.prisma.country.findUnique({
      where: { code: query.countryCode.toUpperCase() },
      select: { code: true, enabledShippingProviders: true, isActive: true },
    });
    if (!country || !country.isActive) {
      throw new ServiceUnavailableException(`Country "${query.countryCode}" is not active`);
    }

    const enabled = Array.isArray(country.enabledShippingProviders)
      ? (country.enabledShippingProviders as string[]).map((k) => k.toLowerCase())
      : [];

    const options: ShippingRateOption[] = [];
    for (const providerKey of enabled) {
      const adapter = this.registry.getAdapter(providerKey);
      const rates = await adapter.getRates(query);
      options.push(...rates);
    }

    return options;
  }

  async createManualShipment(input: {
    orderId: string;
    methodId?: string;
    carrierKey?: string;
    providerKey?: string;
    carrierName: string;
    trackingNumber?: string;
    deliveryNotes?: string;
    actorId: string;
  }) {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, shippingStatus: true },
    });
    if (!order) throw new NotFoundException('Order not found');

    const adapterKey = (input.providerKey ?? input.carrierKey ?? 'manual').trim().toLowerCase();
    const adapter = this.registry.getAdapter(adapterKey);
    const createdResult = await adapter.createShipment({
      orderId: input.orderId,
      methodId: input.methodId,
      carrierName: input.carrierName,
      trackingNumber: input.trackingNumber,
      deliveryNotes: input.deliveryNotes,
    });

    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const shipment = await tx.shipment.create({
        data: {
          orderId: input.orderId,
          methodId: input.methodId ?? null,
          carrierName: createdResult.carrierName,
          trackingNumber: createdResult.trackingNumber ?? null,
          externalShipmentId: createdResult.externalShipmentId ?? null,
          status: createdResult.status,
          deliveryNotes: input.deliveryNotes ?? null,
          shippedAt: createdResult.status === 'SHIPPED' ? now : null,
          trackingEvents: {
            create: {
              status: createdResult.status,
              description:
                createdResult.status === 'SHIPPED'
                  ? `Shipped via ${createdResult.carrierName}`
                  : 'Shipment prepared for dispatch',
              occurredAt: now,
            },
          },
        },
        include: { trackingEvents: true },
      });

      if (order.shippingStatus !== createdResult.status) {
        await tx.order.update({
          where: { id: input.orderId },
          data: { shippingStatus: createdResult.status },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: input.orderId,
            domain: 'SHIPPING',
            fromStatus: order.shippingStatus,
            toStatus: createdResult.status,
            note: `Carrier: ${createdResult.carrierName}`,
            actorId: input.actorId,
          },
        });
      }

      return shipment;
    });
  }

  async updateShipmentStatus(input: {
    shipmentId: string;
    nextStatus: ShippingStatus;
    location?: string;
    description: string;
    actorId: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const shipment = await tx.shipment.findUnique({ where: { id: input.shipmentId } });
      if (!shipment) throw new NotFoundException('Shipment not found');

      const allowed = ALLOWED_SHIPPING_TRANSITIONS[shipment.status] ?? [];
      if (!allowed.includes(input.nextStatus)) {
        throw new ConflictException(
          `Invalid shipment status transition from ${shipment.status} to ${input.nextStatus}`,
        );
      }

      const now = new Date();
      const updated = await tx.shipment.update({
        where: { id: input.shipmentId },
        data: {
          status: input.nextStatus,
          ...(input.nextStatus === 'SHIPPED' && !shipment.shippedAt ? { shippedAt: now } : {}),
          ...(input.nextStatus === 'DELIVERED' ? { deliveredAt: now } : {}),
          trackingEvents: {
            create: {
              status: input.nextStatus,
              location: input.location ?? null,
              description: input.description,
              occurredAt: now,
            },
          },
        },
        include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
      });

      await tx.order.update({
        where: { id: shipment.orderId },
        data: { shippingStatus: input.nextStatus },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: shipment.orderId,
          domain: 'SHIPPING',
          fromStatus: shipment.status,
          toStatus: input.nextStatus,
          note: input.description,
          actorId: input.actorId,
        },
      });

      return updated;
    });
  }

  async trackByNumber(trackingNumber: string): Promise<TrackingResult> {
    for (const adapter of this.registry.listAll()) {
      const result = await adapter.trackShipment(trackingNumber);
      if (result) return result;
    }
    throw new NotFoundException('Tracking number not found');
  }

  createRate(dto: {
    zoneId: string;
    methodId: string;
    flatRate: string;
    freeShippingThreshold?: string;
    estimatedDaysMin?: number;
    estimatedDaysMax?: number;
  }) {
    return this.prisma.shippingRate.upsert({
      where: { zoneId_methodId: { zoneId: dto.zoneId, methodId: dto.methodId } },
      update: {
        flatRate: new Prisma.Decimal(dto.flatRate),
        freeShippingThreshold: dto.freeShippingThreshold
          ? new Prisma.Decimal(dto.freeShippingThreshold)
          : null,
        estimatedDaysMin: dto.estimatedDaysMin ?? null,
        estimatedDaysMax: dto.estimatedDaysMax ?? null,
        isActive: true,
      },
      create: {
        zoneId: dto.zoneId,
        methodId: dto.methodId,
        flatRate: new Prisma.Decimal(dto.flatRate),
        freeShippingThreshold: dto.freeShippingThreshold
          ? new Prisma.Decimal(dto.freeShippingThreshold)
          : null,
        estimatedDaysMin: dto.estimatedDaysMin ?? null,
        estimatedDaysMax: dto.estimatedDaysMax ?? null,
      },
    });
  }
}
