import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, PaymentStatus, Prisma, ShippingStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { createHash } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { CartService } from '../cart/cart.service';
import { PaymentGatewaysService } from '../payments/payment-gateways.service';
import { ShippingConfigService } from '../shipping/shipping-config.service';
import { ShippingService } from '../shipping/shipping.service';
import { CouponsService } from '../coupons/coupons.service';

export const ORDER_LIFECYCLE_STATUSES = [
  'PENDING',
  'UNDER_REVIEW',
  'PAID_CONFIRMED',
  'CONFIRMED',
  'PROCESSING',
  'READY_FOR_SHIPMENT',
  'SHIPPED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'RETURNED',
  'CANCELLED',
] as const;

export type OrderLifecycleStatus = (typeof ORDER_LIFECYCLE_STATUSES)[number];

interface LifecycleTarget {
  orderStatus: OrderStatus;
  paymentStatus?: PaymentStatus;
  shippingStatus?: ShippingStatus;
  defaultNoteAr: string;
}

const LIFECYCLE_STAGE_MAP: Record<OrderLifecycleStatus, LifecycleTarget> = {
  PENDING: { orderStatus: 'PENDING', defaultNoteAr: 'تم استلام الطلب' },
  UNDER_REVIEW: { orderStatus: 'PENDING', defaultNoteAr: 'الطلب تحت المراجعة' },
  PAID_CONFIRMED: {
    orderStatus: 'CONFIRMED',
    paymentStatus: 'PAID',
    defaultNoteAr: 'تم الدفع وتأكيد الطلب',
  },
  CONFIRMED: { orderStatus: 'CONFIRMED', defaultNoteAr: 'تم تأكيد الطلب' },
  PROCESSING: { orderStatus: 'PROCESSING', defaultNoteAr: 'الطلب قيد التجهيز' },
  READY_FOR_SHIPMENT: {
    orderStatus: 'PROCESSING',
    shippingStatus: 'READY_FOR_SHIPMENT',
    defaultNoteAr: 'الطلب جاهز للشحن',
  },
  SHIPPED: {
    orderStatus: 'PROCESSING',
    shippingStatus: 'SHIPPED',
    defaultNoteAr: 'تم تسليم الطلب لشركة الشحن',
  },
  IN_TRANSIT: {
    orderStatus: 'PROCESSING',
    shippingStatus: 'IN_TRANSIT',
    defaultNoteAr: 'الشحنة في الطريق للعميل',
  },
  OUT_FOR_DELIVERY: {
    orderStatus: 'PROCESSING',
    shippingStatus: 'OUT_FOR_DELIVERY',
    defaultNoteAr: 'الشحنة خرجت مع المندوب',
  },
  DELIVERED: {
    orderStatus: 'COMPLETED',
    shippingStatus: 'DELIVERED',
    defaultNoteAr: 'تم التسليم للعميل',
  },
  COMPLETED: {
    orderStatus: 'COMPLETED',
    shippingStatus: 'DELIVERED',
    defaultNoteAr: 'مكتمل',
  },
  RETURNED: {
    orderStatus: 'RETURNED',
    shippingStatus: 'RETURNED',
    defaultNoteAr: 'مرتجع',
  },
  CANCELLED: { orderStatus: 'CANCELLED', defaultNoteAr: 'ملغى' },
};

export function resolveOrderDisplayStatus(order: {
  orderStatus: OrderStatus;
  shippingStatus: ShippingStatus;
  shippingAddressSnap?: unknown;
}): OrderLifecycleStatus {
  const snap =
    order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
      ? (order.shippingAddressSnap as Record<string, unknown>)
      : {};
  const saved = typeof snap.stageStatus === 'string' ? snap.stageStatus : null;
  if (saved && (ORDER_LIFECYCLE_STATUSES as readonly string[]).includes(saved)) {
    return saved as OrderLifecycleStatus;
  }
  if (order.orderStatus === 'CANCELLED') return 'CANCELLED';
  if (order.orderStatus === 'RETURNED' || order.shippingStatus === 'RETURNED') return 'RETURNED';
  if (order.shippingStatus === 'OUT_FOR_DELIVERY') return 'OUT_FOR_DELIVERY';
  if (order.shippingStatus === 'SHIPPED' || order.shippingStatus === 'IN_TRANSIT') return 'SHIPPED';
  if (order.shippingStatus === 'DELIVERED') {
    return order.orderStatus === 'COMPLETED' ? 'COMPLETED' : 'DELIVERED';
  }
  if (order.orderStatus === 'CONFIRMED') return 'PAID_CONFIRMED';
  return order.orderStatus;
}

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'PROCESSING', 'COMPLETED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'COMPLETED', 'CANCELLED', 'RETURNED'],
  PROCESSING: ['COMPLETED', 'CANCELLED', 'RETURNED'],
  COMPLETED: ['RETURNED'],
  CANCELLED: [],
  RETURNED: [],
};

const RESERVATION_TTL_MINUTES = 15;

export interface CreateDirectOrderInput {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  city: string;
  address: string;
  district?: string;
  region?: string;
  postalCode?: string;
  paymentMethodKey: string;
  shippingMode: 'manual' | 'carrier' | 'none';
  carrierKey?: string;
  promoCode?: string;
  customerNote?: string;
  bankTransferReceipt?: string;
  items: Array<{ sku: string; qty: number }>;
  customerId?: string | null;
  countryCode?: 'SA' | 'EG';
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly cartService: CartService,
    private readonly shippingConfigService: ShippingConfigService,
    private readonly shippingService: ShippingService,
    private readonly paymentGatewaysService: PaymentGatewaysService,
    private readonly couponsService: CouponsService,
  ) {}

  async createDirectOrder(input: CreateDirectOrderInput) {
    if (!input.items?.length) {
      throw new BadRequestException('Order must contain at least one item');
    }

    // Aggregate quantities by SKU
    const qtyBySku = new Map<string, number>();
    for (const row of input.items) {
      const sku = row.sku.trim();
      if (!sku || !Number.isInteger(row.qty) || row.qty <= 0) {
        throw new BadRequestException(`Invalid item entry for SKU "${row.sku}"`);
      }
      qtyBySku.set(sku, (qtyBySku.get(sku) ?? 0) + row.qty);
    }

    const skus = Array.from(qtyBySku.keys());
    const products = await this.prisma.product.findMany({
      where: { sku: { in: skus }, status: 'PUBLISHED' },
      include: { inventory: true },
    });

    if (products.length !== skus.length) {
      const found = new Set(products.map((p) => p.sku));
      const missing = skus.filter((s) => !found.has(s));
      throw new NotFoundException(`Product SKU(s) not found or unavailable: ${missing.join(', ')}`);
    }

    const countryCode = input.countryCode ?? 'SA';
    const currencyCode = countryCode === 'EG' ? 'EGP' : 'SAR';
    const country = await this.prisma.country.findUnique({
      where: { code: countryCode },
      select: { isActive: true, currencyCode: true },
    });
    if (!country?.isActive || country.currencyCode !== currencyCode) {
      throw new BadRequestException(`Country "${countryCode}" is not available for checkout`);
    }

    const taxConfig = await this.prisma.taxConfiguration.findFirst({
      where: { countryCode, isDefault: true, isActive: true },
    });
    const taxRate =
      taxConfig?.taxRate ??
      (countryCode === 'SA' ? new Prisma.Decimal('0.1500') : new Prisma.Decimal(0));
    const isTaxInclusive = taxConfig?.isTaxInclusive ?? true;

    // Server-authoritative item totals
    let subtotal = new Prisma.Decimal(0);
    const lineItems = products.map((product) => {
      const qty = qtyBySku.get(product.sku)!;
      const regularPrice = countryCode === 'EG' ? product.regularPriceEgp : product.regularPrice;
      const salePrice = countryCode === 'EG' ? product.salePriceEgp : product.salePrice;
      if (!regularPrice) {
        throw new BadRequestException(
          `Product "${product.sku}" does not have a price configured for ${currencyCode}`,
        );
      }
      const unitPrice = salePrice ?? regularPrice;
      const lineTotal = unitPrice.mul(qty).toDecimalPlaces(2);
      const taxAmount = isTaxInclusive
        ? lineTotal.sub(lineTotal.div(new Prisma.Decimal(1).add(taxRate)).toDecimalPlaces(2))
        : lineTotal.mul(taxRate).toDecimalPlaces(2);

      subtotal = subtotal.add(lineTotal);

      return {
        productId: product.id,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        sku: product.sku,
        unitPrice,
        quantity: qty,
        taxRate,
        taxAmount: taxAmount.toDecimalPlaces(2),
        lineTotal,
        trackInventory: product.trackInventory,
      };
    });

    // Optional server-authoritative coupon validation
    let discountTotal = new Prisma.Decimal(0);
    let appliedCoupon: { id: string; code: string } | null = null;
    if (input.promoCode?.trim()) {
      const evaluated = await this.couponsService.evaluateCoupon(input.promoCode, subtotal);
      if (!evaluated.valid || !evaluated.entity) {
        throw new BadRequestException(evaluated.reason ?? 'Invalid promo code');
      }
      discountTotal = evaluated.discountDecimal;
      appliedCoupon = { id: evaluated.entity.id, code: evaluated.entity.code };
    }

    const discountedSubtotal = Prisma.Decimal.max(new Prisma.Decimal(0), subtotal.sub(discountTotal));

    // Server-authoritative check: does any ordered product require shipping?
    const shippingFlagsSetting = await this.prisma.storeSetting.findUnique({
      where: { key: 'product_shipping_flags' },
      select: { value: true },
    });
    const shippingFlagsRaw =
      shippingFlagsSetting?.value &&
      typeof shippingFlagsSetting.value === 'object' &&
      !Array.isArray(shippingFlagsSetting.value)
        ? (shippingFlagsSetting.value as Record<string, unknown>)
        : {};
    const orderRequiresShipping = products.some((p) => shippingFlagsRaw[p.id] !== false);

    // Validate shipping config & compute server-authoritative shipping cost
    const shippingCfg = await this.shippingConfigService.getPublicConfig(countryCode);
    let shippingTotal = new Prisma.Decimal(0);
    let effectiveShippingMode: 'manual' | 'carrier' | 'none' = input.shippingMode;
    let resolvedCarrierKey: string | null = null;
    let resolvedCarrierName = shippingCfg.manual.labelAr || shippingCfg.manual.labelEn;
    let resolvedCity = input.city.trim();
    let resolvedAddress = input.address.trim();

    if (!orderRequiresShipping) {
      effectiveShippingMode = 'none';
      shippingTotal = new Prisma.Decimal(0);
      resolvedCarrierKey = null;
      resolvedCarrierName = 'بدون شحن (تسليم إلكتروني)';
      if (!resolvedCity) resolvedCity = 'غير مطلوب';
      if (!resolvedAddress) resolvedAddress = 'لا يتطلب شحن';
    } else {
      if (input.shippingMode === 'none') {
        throw new BadRequestException('One or more products in this order require shipping');
      }
      if (!resolvedCity || !resolvedAddress) {
        throw new BadRequestException('city and address are required when shipping is needed');
      }

      if (input.shippingMode === 'carrier') {
        const key = input.carrierKey?.trim().toLowerCase();
        const carrier = key
          ? shippingCfg.carriers.find((c) => c.key === key)
          : shippingCfg.carriers.find((c) => c.isDefault) ?? shippingCfg.carriers[0];
        if (carrier) {
          effectiveShippingMode = 'carrier';
          resolvedCarrierKey = carrier.key;
          resolvedCarrierName = carrier.nameAr || carrier.nameEn;
          const freeThreshold = carrier.freeShippingThreshold;
          shippingTotal =
            freeThreshold !== null && discountedSubtotal.gte(freeThreshold)
              ? new Prisma.Decimal(0)
              : new Prisma.Decimal(carrier.flatRate);
        } else {
          if (!shippingCfg.manual.enabled) {
            throw new BadRequestException('No configured shipping method is available for this country');
          }
          effectiveShippingMode = 'manual';
          resolvedCarrierKey = null;
          resolvedCarrierName = shippingCfg.manual.labelAr || shippingCfg.manual.labelEn;
          const freeThreshold = shippingCfg.manual.freeShippingThreshold;
          shippingTotal =
            freeThreshold !== null && discountedSubtotal.gte(freeThreshold)
              ? new Prisma.Decimal(0)
              : new Prisma.Decimal(shippingCfg.manual.flatRate);
        }
      } else {
        if (!shippingCfg.manual.enabled) {
          throw new BadRequestException('Manual shipping is not enabled for this country');
        }
        effectiveShippingMode = 'manual';
        resolvedCarrierKey = null;
        resolvedCarrierName = shippingCfg.manual.labelAr || shippingCfg.manual.labelEn;
        const freeThreshold = shippingCfg.manual.freeShippingThreshold;
        shippingTotal =
          freeThreshold !== null && discountedSubtotal.gte(freeThreshold)
            ? new Prisma.Decimal(0)
            : new Prisma.Decimal(shippingCfg.manual.flatRate);
      }
    }

    // Validate payment method key & compute optional payment fee surcharge
    const enabledGateways = await this.paymentGatewaysService.listPublic(countryCode);
    const selectedGateway = enabledGateways.find(
      (g) => g.key.toLowerCase() === input.paymentMethodKey.trim().toLowerCase(),
    );
    if (!selectedGateway) {
      throw new BadRequestException('Selected payment method is not enabled for this country');
    }
    const paymentFee = selectedGateway
      ? new Prisma.Decimal(selectedGateway.feeFixed)
          .add(discountedSubtotal.mul(selectedGateway.feePercent).div(100))
          .toDecimalPlaces(2)
      : new Prisma.Decimal(0);

    const taxTotal = lineItems
      .reduce((acc, item) => acc.add(item.taxAmount), new Prisma.Decimal(0))
      .toDecimalPlaces(2);
    const baseTotal = isTaxInclusive ? discountedSubtotal : discountedSubtotal.add(taxTotal);
    const grandTotal = baseTotal.add(shippingTotal).add(paymentFee).toDecimalPlaces(2);

    const orderNumber = `ORD-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const reservationExpiresAt = new Date(Date.now() + RESERVATION_TTL_MINUTES * 60 * 1000);

    const normalizedPaymentMethod = input.paymentMethodKey.trim().toLowerCase();
    const guestPaymentToken = input.customerId ? null : randomBytes(32).toString('hex');
    const guestPaymentTokenHash = guestPaymentToken
      ? createHash('sha256').update(guestPaymentToken).digest('hex')
      : null;
    const cleanedReceipt = input.bankTransferReceipt?.trim() || null;
    const isAwaitingBankReview = normalizedPaymentMethod === 'bank_transfer' && Boolean(cleanedReceipt);

    const shippingAddressSnap: Record<string, string | null> = {
      recipient: input.customerName.trim(),
      customerName: input.customerName.trim(),
      email: input.customerEmail.trim().toLowerCase(),
      phone: input.customerPhone.trim(),
      countryCode,
      city: resolvedCity,
      street: resolvedAddress,
      address: resolvedAddress,
      ...(input.district?.trim() ? { district: input.district.trim() } : {}),
      ...(input.region?.trim() ? { region: input.region.trim() } : {}),
      ...(input.postalCode?.trim() ? { postalCode: input.postalCode.trim() } : {}),
      paymentMethodKey: normalizedPaymentMethod,
      paymentFee: paymentFee.toFixed(2),
      shippingMode: effectiveShippingMode,
      requiresShipping: orderRequiresShipping ? 'true' : 'false',
      carrierKey: resolvedCarrierKey,
      carrierName: resolvedCarrierName,
      promoCode: appliedCoupon?.code ?? null,
      ...(cleanedReceipt ? { bankTransferReceipt: cleanedReceipt } : {}),
    };

    const createdOrder = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          orderNumber,
          customerId: input.customerId ?? null,
          guestEmail: input.customerEmail.trim().toLowerCase(),
          guestPhone: input.customerPhone.trim(),
          guestPaymentTokenHash,
          countryCode,
          currencyCode,
          orderStatus: 'PENDING',
          paymentStatus: isAwaitingBankReview ? 'AWAITING_REVIEW' : 'PENDING',
          shippingStatus: 'NOT_SHIPPED',
          subtotal,
          discountTotal,
          shippingTotal,
          taxTotal,
          grandTotal,
          shippingAddressSnap,
          reservationExpiresAt,
          customerNote: input.customerNote ?? null,
          items: {
            create: lineItems.map(({ trackInventory: _omit, ...item }) => item),
          },
          statusHistory: {
            create: [
              {
                domain: 'ORDER',
                fromStatus: 'NONE',
                toStatus: 'PENDING',
                note: 'تم إنشاء الطلب بنجاح',
                actorId: input.customerId ?? null,
              },
              ...(isAwaitingBankReview
                ? [
                    {
                      domain: 'PAYMENT' as const,
                      fromStatus: 'PENDING',
                      toStatus: 'AWAITING_REVIEW',
                      note: 'تم رفع إيصال التحويل البنكي وهو بانتظار المراجعة',
                      actorId: input.customerId ?? null,
                    },
                  ]
                : []),
            ],
          },
        },
        include: {
          items: true,
          statusHistory: { orderBy: { createdAt: 'desc' } },
        },
      });

      for (const item of lineItems) {
        if (!item.trackInventory) continue;
        await this.inventoryService.reserveStock(
          {
            productId: item.productId,
            variantId: null,
            quantity: item.quantity,
            referenceId: order.orderNumber,
            actorId: input.customerId ?? null,
          },
          tx,
        );
      }

      if (appliedCoupon) {
        await this.couponsService.consumeCouponAtomically(tx, {
          couponId: appliedCoupon.id,
          orderId: order.id,
          customerId: input.customerId ?? null,
          discount: discountTotal,
        });
      }

      return {
        ...order,
        guestPaymentToken,
        bankTransferReceipt: cleanedReceipt,
        timeline: order.statusHistory,
      };
    });

    // External Aramex SOAP call MUST run strictly outside the DB transaction.
    let autoShipment: {
      created: boolean;
      trackingNumber?: string | null;
      status: string;
    } | null = null;
    if (
      orderRequiresShipping &&
      effectiveShippingMode === 'carrier' &&
      resolvedCarrierKey === 'aramex' &&
      normalizedPaymentMethod === 'cod'
    ) {
      const outcome = await this.shippingService.autoCreateAramexShipmentForOrder(
        createdOrder.id,
        'ORDER_COD',
        input.customerId ?? 'SYSTEM_COD_CHECKOUT',
      );
      autoShipment = {
        created: outcome.created,
        trackingNumber: outcome.trackingNumber ?? null,
        status: outcome.created
          ? 'CREATED'
          : outcome.alreadyExists
            ? 'ALREADY_EXISTS'
            : outcome.skipped
              ? 'SKIPPED'
              : 'FAILED',
      };
    }

    return {
      ...createdOrder,
      ...(autoShipment ? { autoShipment } : {}),
    };
  }

  async createOrderFromCart(
    customerId: string,
    shippingAddress: Record<string, string>,
    customerNote?: string,
  ) {
    const cart = await this.cartService.computeCart(customerId);
    if (cart.items.length === 0) {
      throw new BadRequestException('Cannot create order from an empty cart');
    }

    const orderNumber = `ORD-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const taxRate = new Prisma.Decimal(cart.taxRate);
    const subtotal = new Prisma.Decimal(cart.subtotal);
    const taxTotal = new Prisma.Decimal(cart.taxAmount);
    const grandTotal = new Prisma.Decimal(cart.estimatedTotal);
    const reservationExpiresAt = new Date(Date.now() + RESERVATION_TTL_MINUTES * 60 * 1000);

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          orderNumber,
          customerId,
          countryCode: 'SA',
          currencyCode: cart.currencyCode,
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          shippingStatus: 'NOT_SHIPPED',
          subtotal,
          discountTotal: new Prisma.Decimal(0),
          shippingTotal: new Prisma.Decimal(0),
          taxTotal,
          grandTotal,
          shippingAddressSnap: shippingAddress,
          reservationExpiresAt,
          customerNote: customerNote ?? null,
          items: {
            create: cart.items.map((item) => {
              const lineTotal = new Prisma.Decimal(item.lineTotal);
              const lineTax = cart.isTaxInclusive
                ? lineTotal.sub(lineTotal.div(new Prisma.Decimal(1).add(taxRate)).toDecimalPlaces(2))
                : lineTotal.mul(taxRate).toDecimalPlaces(2);

              return {
                productId: item.productId,
                variantId: item.variantId,
                productNameAr: item.nameAr,
                productNameEn: item.nameEn,
                sku: item.sku,
                unitPrice: new Prisma.Decimal(item.unitPrice),
                quantity: item.quantity,
                discountAmount: new Prisma.Decimal(0),
                taxRate,
                taxAmount: lineTax.toDecimalPlaces(2),
                lineTotal,
              };
            }),
          },
          statusHistory: {
            create: {
              domain: 'ORDER',
              fromStatus: 'NONE',
              toStatus: 'PENDING',
              note: 'Order created with atomic inventory reservation',
              actorId: customerId,
            },
          },
        },
        include: { items: true, statusHistory: { orderBy: { createdAt: 'desc' } } },
      });

      // Atomic reservation for every line item (rolls back whole order on insufficient stock)
      for (const item of cart.items) {
        await this.inventoryService.reserveStock(
          {
            productId: item.variantId ? null : item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            referenceId: order.orderNumber,
            actorId: customerId,
          },
          tx,
        );
      }

      // Clear customer cart items inside the same transaction
      await tx.cartItem.deleteMany({ where: { cartId: cart.cartId } });

      return { ...order, timeline: order.statusHistory };
    });
  }

  async transitionOrderStatus(
    orderId: string,
    requestedStatus: OrderLifecycleStatus | OrderStatus,
    actorId: string,
    note?: string,
    overrides?: {
      paymentStatus?: PaymentStatus;
      shippingStatus?: ShippingStatus;
      carrierName?: string;
    },
  ) {
    const stageKey: OrderLifecycleStatus = (ORDER_LIFECYCLE_STATUSES as readonly string[]).includes(
      requestedStatus,
    )
      ? (requestedStatus as OrderLifecycleStatus)
      : 'PENDING';
    const target = LIFECYCLE_STAGE_MAP[stageKey];
    const nextOrderStatus = target.orderStatus;
    const nextPaymentStatus = overrides?.paymentStatus ?? target.paymentStatus;
    const nextShippingStatus = overrides?.shippingStatus ?? target.shippingStatus;

    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('Order not found');

      if (order.orderStatus !== nextOrderStatus) {
        const allowed = ALLOWED_ORDER_TRANSITIONS[order.orderStatus] ?? [];
        if (!allowed.includes(nextOrderStatus)) {
          throw new ConflictException(
            `Invalid order status transition from ${order.orderStatus} to ${nextOrderStatus}`,
          );
        }
      }

      const prevSnap =
        order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
          ? { ...(order.shippingAddressSnap as Record<string, unknown>) }
          : {};
      const updatedSnap: Record<string, unknown> = {
        ...prevSnap,
        stageStatus: stageKey,
        ...(overrides?.carrierName?.trim() ? { carrierName: overrides.carrierName.trim() } : {}),
      };

      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          orderStatus: nextOrderStatus,
          ...(nextPaymentStatus ? { paymentStatus: nextPaymentStatus } : {}),
          ...(nextShippingStatus ? { shippingStatus: nextShippingStatus } : {}),
          shippingAddressSnap: updatedSnap as Prisma.InputJsonValue,
        },
      });

      const historyNote = note?.trim() || target.defaultNoteAr;
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          domain: 'ORDER',
          fromStatus: order.orderStatus,
          toStatus: stageKey,
          note: historyNote,
          actorId,
        },
      });

      if (nextPaymentStatus && nextPaymentStatus !== order.paymentStatus) {
        await tx.orderStatusHistory.create({
          data: {
            orderId,
            domain: 'PAYMENT',
            fromStatus: order.paymentStatus,
            toStatus: nextPaymentStatus,
            note: historyNote,
            actorId,
          },
        });
      }

      if (nextShippingStatus && nextShippingStatus !== order.shippingStatus) {
        await tx.orderStatusHistory.create({
          data: {
            orderId,
            domain: 'SHIPPING',
            fromStatus: order.shippingStatus,
            toStatus: nextShippingStatus,
            note: historyNote,
            actorId,
          },
        });
      }

      // Release reserved stock if cancelled prior to capture/shipment
      if (
        nextOrderStatus === 'CANCELLED' &&
        order.orderStatus !== 'CANCELLED' &&
        order.paymentStatus !== 'PAID'
      ) {
        for (const item of order.items) {
          await this.inventoryService.releaseReservedStock(
            {
              productId: item.variantId ? null : item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
              referenceId: order.orderNumber,
              actorId,
            },
            tx,
          );
        }
      }

      const statusHistory = await tx.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { createdAt: 'desc' },
      });

      return {
        ...updated,
        displayStatus: resolveOrderDisplayStatus(updated),
        statusHistory,
        timeline: statusHistory,
      };
    });

    if (
      stageKey === 'CONFIRMED' ||
      stageKey === 'PAID_CONFIRMED' ||
      stageKey === 'PROCESSING' ||
      stageKey === 'READY_FOR_SHIPMENT'
    ) {
      await this.shippingService.autoCreateAramexShipmentForOrder(
        orderId,
        'ORDER_CONFIRMED',
        actorId,
      );
    }

    return result;
  }

  async reviewBankTransfer(
    orderId: string,
    decision: 'APPROVED' | 'REJECTED',
    actorId: string,
    note?: string,
  ) {
    const trimmedNote = note?.trim() || null;

    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!order) {
        throw new NotFoundException('Order not found');
      }

      const addressSnap =
        order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
          ? { ...(order.shippingAddressSnap as Record<string, unknown>) }
          : {};

      const isBankTransfer =
        String(addressSnap.paymentMethodKey ?? '').toLowerCase() === 'bank_transfer';
      if (order.paymentStatus !== 'AWAITING_REVIEW' && !(isBankTransfer && order.paymentStatus === 'PENDING')) {
        throw new ConflictException(
          `Order payment status ${order.paymentStatus} is not eligible for bank transfer review`,
        );
      }

      const previousPaymentStatus = order.paymentStatus;
      const previousOrderStatus = order.orderStatus;
      const nextPaymentStatus = decision === 'APPROVED' ? 'PAID' : 'FAILED';
      const shouldConfirmOrder = decision === 'APPROVED' && order.orderStatus === 'PENDING';
      const nextOrderStatus = shouldConfirmOrder ? 'CONFIRMED' : order.orderStatus;

      const updatedSnap: Record<string, unknown> = {
        ...addressSnap,
        bankTransferReview: {
          decision,
          note: trimmedNote,
          reviewedBy: actorId,
          reviewedAt: new Date().toISOString(),
        },
      };

      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          paymentStatus: nextPaymentStatus,
          orderStatus: nextOrderStatus,
          shippingAddressSnap: updatedSnap as Prisma.InputJsonValue,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          domain: 'PAYMENT',
          fromStatus: previousPaymentStatus,
          toStatus: nextPaymentStatus,
          note:
            trimmedNote ??
            (decision === 'APPROVED'
              ? 'تم اعتماد إيصال التحويل البنكي وتأكيد الدفع'
              : 'تم رفض إيصال التحويل البنكي'),
          actorId,
        },
      });

      if (shouldConfirmOrder) {
        await tx.orderStatusHistory.create({
          data: {
            orderId,
            domain: 'ORDER',
            fromStatus: previousOrderStatus,
            toStatus: 'CONFIRMED',
            note: trimmedNote ?? 'تم تأكيد الطلب تلقائياً بعد اعتماد التحويل البنكي',
            actorId,
          },
        });
      }

      const statusHistory = await tx.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { createdAt: 'desc' },
      });

      return {
        ...updated,
        displayStatus: resolveOrderDisplayStatus(updated),
        bankTransferReceipt:
          typeof updatedSnap.bankTransferReceipt === 'string'
            ? updatedSnap.bankTransferReceipt
            : null,
        statusHistory,
        timeline: statusHistory,
      };
    });

    if (decision === 'APPROVED') {
      await this.shippingService.autoCreateAramexShipmentForOrder(
        orderId,
        'BANK_TRANSFER_APPROVED',
        actorId,
      );
    }

    return result;
  }

  async trackOrderByNumber(orderNumberRaw: string) {
    const orderNumber = orderNumberRaw.trim().toUpperCase();
    const order = await this.prisma.order.findFirst({
      where: { orderNumber: { equals: orderNumber, mode: 'insensitive' } },
      include: {
        items: true,
        shipments: {
          include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
          orderBy: { createdAt: 'desc' },
        },
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const addressSnap = (order.shippingAddressSnap ?? {}) as Record<string, unknown>;
    const latestShipment = order.shipments[0] ?? null;

    const timeline = order.statusHistory.map((h) => ({
      id: h.id,
      domain: h.domain,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      note: h.note,
      createdAt: h.createdAt,
    }));

    return {
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      displayStatus: resolveOrderDisplayStatus(order),
      paymentStatus: order.paymentStatus,
      shippingStatus: order.shippingStatus,
      currencyCode: order.currencyCode,
      subtotal: order.subtotal,
      discountTotal: order.discountTotal,
      shippingTotal: order.shippingTotal,
      taxTotal: order.taxTotal,
      grandTotal: order.grandTotal,
      placedAt: order.placedAt,
      updatedAt: order.updatedAt,
      city: typeof addressSnap.city === 'string' ? addressSnap.city : null,
      shippingMode: typeof addressSnap.shippingMode === 'string' ? addressSnap.shippingMode : null,
      requiresShipping: addressSnap.requiresShipping !== 'false' && addressSnap.shippingMode !== 'none',
      paymentMethodKey:
        typeof addressSnap.paymentMethodKey === 'string' ? addressSnap.paymentMethodKey : null,
      carrierKey: typeof addressSnap.carrierKey === 'string' ? addressSnap.carrierKey : null,
      carrierName:
        latestShipment?.carrierName ??
        (typeof addressSnap.carrierName === 'string' ? addressSnap.carrierName : null),
      trackingNumber: latestShipment?.trackingNumber ?? null,
      bankTransferReceipt:
        typeof addressSnap.bankTransferReceipt === 'string'
          ? addressSnap.bankTransferReceipt
          : null,
      items: order.items.map((item) => ({
        sku: item.sku,
        productNameAr: item.productNameAr,
        productNameEn: item.productNameEn,
        unitPrice: item.unitPrice,
        quantity: item.quantity,
        lineTotal: item.lineTotal,
      })),
      shipments: order.shipments.map((s) => ({
        id: s.id,
        carrierName: s.carrierName,
        trackingNumber: s.trackingNumber,
        status: s.status,
        shippedAt: s.shippedAt,
        deliveredAt: s.deliveredAt,
        trackingEvents: s.trackingEvents,
      })),
      statusHistory: timeline,
      timeline,
    };
  }

  /**
   * Approved Decision D4 (15-minute reservation TTL):
   * Releases reserved inventory for unpaid PENDING orders past reservationExpiresAt.
   */
  async releaseExpiredReservations(batchSize = 50): Promise<{ releasedCount: number }> {
    const expiredOrders = await this.prisma.order.findMany({
      where: {
        orderStatus: 'PENDING',
        paymentStatus: { in: ['PENDING', 'FAILED', 'CANCELLED'] },
        reservationExpiresAt: { lt: new Date() },
      },
      select: { id: true },
      take: batchSize,
    });

    let releasedCount = 0;
    for (const row of expiredOrders) {
      try {
        await this.transitionOrderStatus(
          row.id,
          'CANCELLED',
          'SYSTEM_RESERVATION_EXPIRY',
          'Auto-cancelled after 15-minute unpaid reservation TTL',
        );
        releasedCount += 1;
      } catch {
        // Order may have transitioned concurrently (e.g. webhook confirmed payment)
      }
    }
    return { releasedCount };
  }
}
