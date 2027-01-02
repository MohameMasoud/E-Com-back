import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { OrderStatus, Prisma, ShippingStatus } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { CryptoVaultService } from '../security/crypto-vault.service';
import type { ShippingRateOption, ShippingRateQuery, TrackingResult } from './contracts/shipping-provider.interface';
import { ShippingProviderRegistry } from './registry/shipping-provider.registry';

export type AutoShipmentTrigger =
  | 'ORDER_COD'
  | 'PAYMENT_PAID'
  | 'BANK_TRANSFER_APPROVED'
  | 'ORDER_CONFIRMED';

export interface AutoShipmentOutcome {
  created: boolean;
  skipped?: boolean;
  alreadyExists?: boolean;
  shipmentId?: string;
  trackingNumber?: string | null;
  mode?: 'test' | 'live' | null;
  reason?: string;
}

const ALLOWED_CARRIER_KEYS = new Set(['aramex', 'smsa', 'dhl', 'spl', 'redbox', 'manual']);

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

export interface NormalizedCarrierStatus {
  shippingStatus: ShippingStatus;
  displayStatus: string;
  orderStatus?: OrderStatus;
  noteAr: string;
}

export function normalizeCarrierStatus(rawStatus: string, carrierName = ''): NormalizedCarrierStatus {
  const s = rawStatus.trim().toUpperCase().replace(/[\s-]+/g, '_');
  const suffix = carrierName.trim() ? ` ${carrierName.trim()}` : '';

  if (['READY', 'READY_FOR_SHIPMENT', 'MANIFESTED', 'LABEL_CREATED', 'DATA_RECEIVED', 'CREATED', 'AWAITING_PICKUP'].includes(s)) {
    return {
      shippingStatus: 'READY_FOR_SHIPMENT',
      displayStatus: 'PROCESSING',
      orderStatus: 'PROCESSING',
      noteAr: 'الطلب قيد التجهيز',
    };
  }
  if (['SHIPPED', 'PICKED_UP', 'COLLECTED', 'RECEIVED_BY_CARRIER', 'DEPARTED_FACILITY', 'IN_WAREHOUSE', 'HANDED_TO_CARRIER'].includes(s)) {
    return {
      shippingStatus: 'SHIPPED',
      displayStatus: 'SHIPPED',
      orderStatus: 'PROCESSING',
      noteAr: `تم تسليم الطلب لشركة الشحن${suffix}`,
    };
  }
  if (['IN_TRANSIT', 'TRANSIT', 'IN_FLIGHT', 'ARRIVED_AT_HUB', 'ON_THE_WAY'].includes(s)) {
    return {
      shippingStatus: 'IN_TRANSIT',
      displayStatus: 'IN_TRANSIT',
      orderStatus: 'PROCESSING',
      noteAr: 'الشحنة في الطريق للعميل',
    };
  }
  if (['OUT_FOR_DELIVERY', 'WITH_COURIER', 'WITH_DRIVER', 'ASSIGNED_TO_COURIER', 'OFD'].includes(s)) {
    return {
      shippingStatus: 'OUT_FOR_DELIVERY',
      displayStatus: 'OUT_FOR_DELIVERY',
      orderStatus: 'PROCESSING',
      noteAr: 'الشحنة خرجت مع المندوب',
    };
  }
  if (['DELIVERED', 'POD', 'COMPLETED', 'SIGNED'].includes(s)) {
    return {
      shippingStatus: 'DELIVERED',
      displayStatus: 'DELIVERED',
      orderStatus: 'COMPLETED',
      noteAr: 'تم التسليم للعميل',
    };
  }
  if (['RETURNED', 'RTO', 'RETURN_TO_SENDER', 'RETURN_COMPLETED', 'RTS'].includes(s)) {
    return {
      shippingStatus: 'RETURNED',
      displayStatus: 'RETURNED',
      orderStatus: 'RETURNED',
      noteAr: 'مرتجع',
    };
  }
  if (['DELIVERY_FAILED', 'FAILED', 'FAILED_ATTEMPT', 'UNDELIVERED', 'EXCEPTION'].includes(s)) {
    return {
      shippingStatus: 'DELIVERY_FAILED',
      displayStatus: 'OUT_FOR_DELIVERY',
      noteAr: 'تعذر تسليم الشحنة مؤقتاً',
    };
  }

  throw new BadRequestException(`Unsupported carrier status "${rawStatus}"`);
}

function mapShippingToOrderSync(shippingStatus: ShippingStatus, carrierName = ''): NormalizedCarrierStatus {
  return normalizeCarrierStatus(shippingStatus, carrierName);
}

/**
 * Independent Shipping Service.
 * Zero dependency on PaymentsModule; communicates with Orders strictly via shippingStatus, orderStatus, and stageStatus.
 */
@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ShippingProviderRegistry,
    private readonly vault: CryptoVaultService,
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

  private extractSnapObject(snap: unknown): Record<string, unknown> {
    return snap && typeof snap === 'object' && !Array.isArray(snap)
      ? (snap as Record<string, unknown>)
      : {};
  }

  private extractLabelUrl(snap: unknown): string | null {
    const obj = this.extractSnapObject(snap);
    if (typeof obj.labelUrl === 'string' && obj.labelUrl.trim()) return obj.labelUrl.trim();
    const meta = obj.aramexShipment;
    if (meta && typeof meta === 'object' && typeof (meta as { labelUrl?: unknown }).labelUrl === 'string') {
      const val = (meta as { labelUrl: string }).labelUrl.trim();
      return val || null;
    }
    return null;
  }

  async createManualShipment(input: {
    orderId: string;
    methodId?: string;
    carrierKey?: string;
    providerKey?: string;
    carrierName: string;
    trackingNumber?: string;
    deliveryNotes?: string;
    autoCreated?: boolean;
    actorId: string;
  }) {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        orderStatus: true,
        shippingStatus: true,
        shippingAddressSnap: true,
        shipments: {
          include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    const adapterKey = (input.providerKey ?? input.carrierKey ?? 'manual').trim().toLowerCase();
    const existingWithTracking = order.shipments.find((s) => Boolean(s.trackingNumber?.trim()));
    if (existingWithTracking) {
      const matchesCarrier =
        input.autoCreated ||
        existingWithTracking.carrierName.toLowerCase().includes(adapterKey) ||
        adapterKey === 'manual';
      if (matchesCarrier) {
        return {
          ...existingWithTracking,
          labelUrl: this.extractLabelUrl(order.shippingAddressSnap),
          alreadyExists: true,
        };
      }
    }

    const adapter = this.registry.getAdapter(adapterKey);
    const createdResult = await adapter.createShipment({
      orderId: input.orderId,
      methodId: input.methodId,
      carrierName: input.carrierName,
      trackingNumber: input.trackingNumber,
      deliveryNotes: input.deliveryNotes,
      autoCreated: input.autoCreated,
    });

    const now = new Date();
    const sync = mapShippingToOrderSync(createdResult.status, createdResult.carrierName);
    const prevSnap = this.extractSnapObject(order.shippingAddressSnap);
    const nextSnap: Record<string, unknown> = {
      ...prevSnap,
      stageStatus: sync.displayStatus,
      carrierName: createdResult.carrierName,
      ...(input.carrierKey ? { carrierKey: input.carrierKey } : {}),
      ...(createdResult.labelUrl ? { labelUrl: createdResult.labelUrl } : {}),
      aramexAutoError: null,
      ...(adapterKey === 'aramex'
        ? {
            aramexShipment: {
              trackingNumber: createdResult.trackingNumber ?? null,
              externalShipmentId: createdResult.externalShipmentId ?? null,
              labelUrl: createdResult.labelUrl ?? null,
              mode: createdResult.mode ?? null,
              productGroup: createdResult.productGroup ?? null,
              productType: createdResult.productType ?? null,
              weightKg: createdResult.weightKg ?? null,
              numberOfPieces: createdResult.numberOfPieces ?? null,
              autoCreated: Boolean(input.autoCreated),
              warnings: createdResult.warnings ?? [],
              createdAt: now.toISOString(),
            },
          }
        : {}),
    };

    const shipment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.shipment.create({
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
                  ? `تم تسليم الطلب لشركة الشحن ${createdResult.carrierName}`
                  : input.autoCreated
                    ? `تم إنشاء بوليصة ${createdResult.carrierName} تلقائياً`
                    : 'الطلب جاهز للشحن',
              occurredAt: now,
            },
          },
        },
        include: { trackingEvents: true },
      });

      const statusChanged = order.shippingStatus !== createdResult.status;
      await tx.order.update({
        where: { id: input.orderId },
        data: {
          shippingStatus: statusChanged ? createdResult.status : order.shippingStatus,
          ...(statusChanged &&
          sync.orderStatus &&
          order.orderStatus !== 'CANCELLED' &&
          order.orderStatus !== 'RETURNED'
            ? { orderStatus: sync.orderStatus }
            : {}),
          shippingAddressSnap: nextSnap as Prisma.InputJsonValue,
        },
      });

      if (statusChanged) {
        await tx.orderStatusHistory.create({
          data: {
            orderId: input.orderId,
            domain: 'SHIPPING',
            fromStatus: order.shippingStatus,
            toStatus: createdResult.status,
            note: input.autoCreated
              ? `تم إنشاء شحنة ${createdResult.carrierName} تلقائياً (${createdResult.trackingNumber ?? ''})`
              : sync.noteAr,
            actorId: input.actorId,
          },
        });
      }

      return created;
    });

    return {
      ...shipment,
      labelUrl: createdResult.labelUrl ?? null,
      mode: createdResult.mode ?? null,
      productGroup: createdResult.productGroup ?? null,
      productType: createdResult.productType ?? null,
      weightKg: createdResult.weightKg ?? null,
      numberOfPieces: createdResult.numberOfPieces ?? null,
      warnings: createdResult.warnings ?? [],
      alreadyExists: false,
    };
  }

  /**
   * Idempotent automated Aramex shipment creation triggered strictly OUTSIDE DB transactions.
   * Never throws so order checkout, payment webhooks, and bank transfer approvals always commit safely.
   */
  async autoCreateAramexShipmentForOrder(
    orderId: string,
    trigger: AutoShipmentTrigger,
    actorId = 'SYSTEM_AUTO_SHIPPING',
  ): Promise<AutoShipmentOutcome> {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          orderNumber: true,
          countryCode: true,
          orderStatus: true,
          shippingStatus: true,
          shippingAddressSnap: true,
          shipments: {
            orderBy: { createdAt: 'desc' },
            select: { id: true, trackingNumber: true },
          },
        },
      });

      if (!order) {
        return { created: false, skipped: true, reason: 'Order not found' };
      }
      if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'RETURNED') {
        return { created: false, skipped: true, reason: `Order status is ${order.orderStatus}` };
      }

      const snap = this.extractSnapObject(order.shippingAddressSnap);
      const shippingMode = String(snap.shippingMode ?? '').trim().toLowerCase();
      const carrierKey = String(snap.carrierKey ?? '').trim().toLowerCase();
      if (snap.requiresShipping === 'false' || shippingMode !== 'carrier' || carrierKey !== 'aramex') {
        return { created: false, skipped: true, reason: 'Order is not assigned to Aramex carrier' };
      }

      const existing = order.shipments.find((s) => Boolean(s.trackingNumber?.trim()));
      if (existing) {
        return {
          created: false,
          skipped: true,
          alreadyExists: true,
          shipmentId: existing.id,
          trackingNumber: existing.trackingNumber,
          reason: 'Shipment already exists for this order',
        };
      }

      const countryCode = order.countryCode.trim().toUpperCase() || 'SA';
      const settingKey = countryCode === 'SA' ? 'shipping_config' : `shipping_config_${countryCode}`;
      const setting = await this.prisma.storeSetting.findUnique({
        where: { key: settingKey },
        select: { value: true },
      });
      const raw = (setting?.value ?? {}) as {
        carriers?: Array<{ key?: string; enabled?: boolean; mode?: string }>;
        aramexSettings?: {
          automation?: {
            autoCreateOnPaid?: boolean;
            autoCreateOnConfirm?: boolean;
            autoCreateOnCod?: boolean;
          };
        };
      };
      const carrierCfg = raw.carriers?.find((c) => c.key?.toLowerCase() === 'aramex');
      if (!carrierCfg?.enabled) {
        return { created: false, skipped: true, reason: 'Aramex carrier is disabled' };
      }

      const automation = raw.aramexSettings?.automation ?? {};
      const triggerEnabled =
        trigger === 'ORDER_COD'
          ? automation.autoCreateOnCod !== false
          : trigger === 'PAYMENT_PAID' || trigger === 'BANK_TRANSFER_APPROVED'
            ? automation.autoCreateOnPaid !== false
            : automation.autoCreateOnConfirm !== false;

      if (!triggerEnabled) {
        return { created: false, skipped: true, reason: `Automation disabled for trigger ${trigger}` };
      }

      const created = await this.createManualShipment({
        orderId: order.id,
        carrierKey: 'aramex',
        providerKey: 'aramex',
        carrierName: 'Aramex',
        autoCreated: true,
        actorId,
      });

      return {
        created: !created.alreadyExists,
        alreadyExists: Boolean(created.alreadyExists),
        shipmentId: created.id,
        trackingNumber: created.trackingNumber,
        mode: carrierCfg.mode === 'live' ? 'live' : 'test',
      };
    } catch (err) {
      const safeMessage =
        err instanceof Error ? err.message.slice(0, 300) : 'Automatic Aramex shipment creation failed';
      this.logger.warn(
        `Auto Aramex shipment failed for order ${orderId} (${trigger}): ${safeMessage}`,
      );
      try {
        const current = await this.prisma.order.findUnique({
          where: { id: orderId },
          select: { shippingAddressSnap: true },
        });
        if (current) {
          const prevSnap = this.extractSnapObject(current.shippingAddressSnap);
          await this.prisma.order.update({
            where: { id: orderId },
            data: {
              shippingAddressSnap: {
                ...prevSnap,
                aramexAutoError: {
                  trigger,
                  message: safeMessage,
                  occurredAt: new Date().toISOString(),
                },
              } as Prisma.InputJsonValue,
            },
          });
        }
      } catch {
        // Best-effort diagnostic update only
      }
      return { created: false, skipped: false, reason: safeMessage };
    }
  }

  async updateShipmentStatus(input: {
    shipmentId: string;
    nextStatus: ShippingStatus;
    location?: string;
    description: string;
    actorId: string;
    allowAnyCarrierTransition?: boolean;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const shipment = await tx.shipment.findUnique({
        where: { id: input.shipmentId },
        include: {
          order: {
            select: {
              id: true,
              orderStatus: true,
              shippingStatus: true,
              shippingAddressSnap: true,
            },
          },
        },
      });
      if (!shipment) throw new NotFoundException('Shipment not found');

      if (!input.allowAnyCarrierTransition) {
        const allowed = ALLOWED_SHIPPING_TRANSITIONS[shipment.status] ?? [];
        if (shipment.status !== input.nextStatus && !allowed.includes(input.nextStatus)) {
          throw new ConflictException(
            `Invalid shipment status transition from ${shipment.status} to ${input.nextStatus}`,
          );
        }
      }

      const now = new Date();
      const sync = mapShippingToOrderSync(input.nextStatus, shipment.carrierName);
      const description = input.description.trim() || sync.noteAr;
      const prevSnap =
        shipment.order.shippingAddressSnap && typeof shipment.order.shippingAddressSnap === 'object'
          ? (shipment.order.shippingAddressSnap as Record<string, unknown>)
          : {};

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
              description,
              occurredAt: now,
            },
          },
        },
        include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
      });

      const nextOrderStatus =
        shipment.order.orderStatus === 'CANCELLED'
          ? 'CANCELLED'
          : sync.orderStatus ?? shipment.order.orderStatus;

      await tx.order.update({
        where: { id: shipment.orderId },
        data: {
          shippingStatus: input.nextStatus,
          orderStatus: nextOrderStatus,
          shippingAddressSnap: {
            ...prevSnap,
            stageStatus: sync.displayStatus,
          } as Prisma.InputJsonValue,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: shipment.orderId,
          domain: 'SHIPPING',
          fromStatus: shipment.status,
          toStatus: sync.displayStatus,
          note: description,
          actorId: input.actorId,
        },
      });

      return updated;
    });
  }

  private async verifyCarrierWebhookSignature(
    carrierKey: string,
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<void> {
    const creds = await this.vault.getDecryptedCredentials('shipping', carrierKey);
    const webhookSecret = creds?.webhookSecret?.trim() || creds?.WEBHOOK_SECRET?.trim();
    if (!webhookSecret) return;

    const headerVal = (name: string): string => {
      const v = headers[name.toLowerCase()];
      return Array.isArray(v) ? v[0] ?? '' : v ?? '';
    };

    const providedToken = headerVal('x-webhook-token') || headerVal('x-carrier-token');
    if (providedToken) {
      const a = Buffer.from(providedToken.trim());
      const b = Buffer.from(webhookSecret);
      if (a.length === b.length && timingSafeEqual(a, b)) return;
      throw new UnauthorizedException('Invalid carrier webhook token');
    }

    const providedSig =
      headerVal('x-webhook-signature') ||
      headerVal('x-carrier-signature') ||
      headerVal('x-signature');
    if (!providedSig || !rawBody) {
      throw new UnauthorizedException('Missing carrier webhook signature');
    }

    const expected = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    const cleanSig = providedSig.trim().replace(/^sha256=/i, '');
    const bufA = Buffer.from(cleanSig, 'utf8');
    const bufB = Buffer.from(expected, 'utf8');
    if (bufA.length !== bufB.length || !timingSafeEqual(bufA, bufB)) {
      throw new UnauthorizedException('Invalid carrier webhook signature');
    }
  }

  async handleCarrierWebhook(params: {
    carrierKey: string;
    payload: {
      trackingNumber?: string;
      orderNumber?: string;
      status: string;
      location?: string;
      note?: string;
    };
    headers: Record<string, string | string[] | undefined>;
    rawBody?: Buffer;
  }) {
    const carrierKey = params.carrierKey.trim().toLowerCase();
    if (!ALLOWED_CARRIER_KEYS.has(carrierKey)) {
      throw new NotFoundException(`Unknown shipping carrier "${params.carrierKey}"`);
    }

    await this.verifyCarrierWebhookSignature(carrierKey, params.rawBody, params.headers);

    const trackingNumber = params.payload.trackingNumber?.trim();
    const orderNumber = params.payload.orderNumber?.trim();
    if (!trackingNumber && !orderNumber) {
      throw new BadRequestException('Either trackingNumber or orderNumber is required');
    }

    let shipment = trackingNumber
      ? await this.prisma.shipment.findFirst({
          where: { trackingNumber },
          orderBy: { createdAt: 'desc' },
        })
      : null;

    if (!shipment && orderNumber) {
      const order = await this.prisma.order.findUnique({
        where: { orderNumber },
        include: { shipments: { orderBy: { createdAt: 'desc' }, take: 1 } },
      });
      if (!order) throw new NotFoundException('Order not found for webhook');
      shipment = order.shipments[0] ?? null;
      if (!shipment) {
        shipment = await this.createManualShipment({
          orderId: order.id,
          carrierKey,
          carrierName: carrierKey.toUpperCase(),
          trackingNumber: trackingNumber || `${carrierKey.slice(0, 3).toUpperCase()}-${order.orderNumber}`,
          actorId: `webhook:${carrierKey}`,
        });
      }
    }

    if (!shipment) {
      throw new NotFoundException('Matching shipment not found');
    }

    const normalized = normalizeCarrierStatus(params.payload.status, shipment.carrierName);
    const updated = await this.updateShipmentStatus({
      shipmentId: shipment.id,
      nextStatus: normalized.shippingStatus,
      location: params.payload.location,
      description: params.payload.note?.trim() || normalized.noteAr,
      actorId: `webhook:${carrierKey}`,
      allowAnyCarrierTransition: true,
    });

    return {
      carrierKey,
      shipmentId: updated.id,
      orderId: updated.orderId,
      trackingNumber: updated.trackingNumber,
      shippingStatus: updated.status,
      displayStatus: normalized.displayStatus,
      description: params.payload.note?.trim() || normalized.noteAr,
    };
  }

  async syncShipmentStatus(shipmentId: string, actorId: string) {
    const shipment = await this.prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: { trackingEvents: { orderBy: { occurredAt: 'desc' }, take: 1 } },
    });
    if (!shipment) throw new NotFoundException('Shipment not found');
    if (!shipment.trackingNumber) {
      throw new BadRequestException('Shipment does not have a tracking number yet');
    }

    const tracked = await this.trackByNumber(shipment.trackingNumber);
    const normalized = normalizeCarrierStatus(tracked.status, shipment.carrierName);
    const latestEvent = tracked.events[0];
    const nextDescription = latestEvent?.description || normalized.noteAr;
    const prevEvent = shipment.trackingEvents[0];

    if (
      prevEvent &&
      shipment.status === normalized.shippingStatus &&
      prevEvent.description === nextDescription
    ) {
      return {
        shipment,
        displayStatus: normalized.displayStatus,
        shippingStatus: shipment.status,
        unchanged: true,
      };
    }

    const updated = await this.updateShipmentStatus({
      shipmentId: shipment.id,
      nextStatus: normalized.shippingStatus,
      location: latestEvent?.location ?? undefined,
      description: nextDescription,
      actorId,
      allowAnyCarrierTransition: true,
    });

    return {
      shipment: updated,
      displayStatus: normalized.displayStatus,
      shippingStatus: updated.status,
      unchanged: false,
    };
  }

  async syncAllActiveAramexShipments(actorId: string) {
    const activeShipments = await this.prisma.shipment.findMany({
      where: {
        trackingNumber: { not: null },
        status: { notIn: ['DELIVERED', 'RETURNED'] },
        carrierName: { contains: 'aramex', mode: 'insensitive' },
      },
      select: { id: true, orderId: true, trackingNumber: true },
      orderBy: { updatedAt: 'asc' },
      take: 50,
    });

    let synced = 0;
    let failed = 0;
    const results: Array<{
      shipmentId: string;
      orderId: string;
      trackingNumber: string | null;
      ok: boolean;
      shippingStatus?: ShippingStatus;
      unchanged?: boolean;
      error?: string;
    }> = [];

    for (const s of activeShipments) {
      try {
        const res = await this.syncShipmentStatus(s.id, actorId);
        synced += 1;
        results.push({
          shipmentId: s.id,
          orderId: s.orderId,
          trackingNumber: s.trackingNumber,
          ok: true,
          shippingStatus: res.shippingStatus,
          unchanged: res.unchanged,
        });
      } catch (err) {
        failed += 1;
        results.push({
          shipmentId: s.id,
          orderId: s.orderId,
          trackingNumber: s.trackingNumber,
          ok: false,
          error: err instanceof Error ? err.message : 'Sync failed',
        });
      }
    }

    return { total: activeShipments.length, synced, failed, results };
  }

  async simulateCarrierOrderStatus(params: {
    orderId: string;
    status: string;
    carrierKey?: string;
    location?: string;
    note?: string;
    actorId: string;
  }) {
    const order = await this.prisma.order.findUnique({
      where: { id: params.orderId },
      include: { shipments: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!order) throw new NotFoundException('Order not found');

    const snap =
      order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
        ? (order.shippingAddressSnap as Record<string, unknown>)
        : {};
    const carrierKey =
      params.carrierKey?.trim().toLowerCase() ||
      (typeof snap.carrierKey === 'string' ? snap.carrierKey : 'manual');
    const carrierName =
      typeof snap.carrierName === 'string' && snap.carrierName.trim()
        ? snap.carrierName.trim()
        : carrierKey.toUpperCase();

    let shipment = order.shipments[0] ?? null;
    if (!shipment) {
      shipment = await this.createManualShipment({
        orderId: order.id,
        carrierKey,
        carrierName,
        trackingNumber: `${carrierKey.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-8)}`,
        actorId: params.actorId,
      });
    }

    const normalized = normalizeCarrierStatus(params.status, shipment.carrierName);
    const updated = await this.updateShipmentStatus({
      shipmentId: shipment.id,
      nextStatus: normalized.shippingStatus,
      location: params.location,
      description: params.note?.trim() || normalized.noteAr,
      actorId: params.actorId,
      allowAnyCarrierTransition: true,
    });

    return {
      shipment: updated,
      orderId: order.id,
      trackingNumber: updated.trackingNumber,
      shippingStatus: updated.status,
      displayStatus: normalized.displayStatus,
      description: params.note?.trim() || normalized.noteAr,
    };
  }

  async trackByNumber(trackingNumber: string): Promise<TrackingResult> {
    for (const adapter of this.registry.listAll()) {
      const result = await adapter.trackShipment(trackingNumber);
      if (result) return result;
    }
    throw new NotFoundException('Tracking number not found');
  }

  async fetchAramexCities(countryCode: string, state = '', nameStartsWith = '') {
    const adapter = this.registry.getAdapter('aramex');
    if (!adapter.fetchCities) {
      throw new ServiceUnavailableException('Aramex location service is unavailable');
    }
    return adapter.fetchCities(countryCode, state, nameStartsWith);
  }

  async validateAramexAddress(input: {
    countryCode: string;
    city: string;
    line1: string;
    line2?: string;
    postcode?: string;
  }) {
    const adapter = this.registry.getAdapter('aramex');
    if (!adapter.validateAddress) {
      throw new ServiceUnavailableException('Aramex location service is unavailable');
    }
    return adapter.validateAddress(input);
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
