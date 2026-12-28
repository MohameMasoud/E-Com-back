import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { CartService } from '../cart/cart.service';

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'CANCELLED'],
  COMPLETED: ['RETURNED'],
  CANCELLED: [],
  RETURNED: [],
};

const RESERVATION_TTL_MINUTES = 15;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly cartService: CartService,
  ) {}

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
        include: { items: true },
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

      return order;
    });
  }

  async transitionOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    actorId: string,
    note?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('Order not found');

      const allowed = ALLOWED_ORDER_TRANSITIONS[order.orderStatus] ?? [];
      if (!allowed.includes(nextStatus)) {
        throw new ConflictException(
          `Invalid order status transition from ${order.orderStatus} to ${nextStatus}`,
        );
      }

      const updated = await tx.order.update({
        where: { id: orderId },
        data: { orderStatus: nextStatus },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          domain: 'ORDER',
          fromStatus: order.orderStatus,
          toStatus: nextStatus,
          note: note ?? null,
          actorId,
        },
      });

      // Release reserved stock if cancelled prior to capture/shipment
      if (nextStatus === 'CANCELLED' && order.paymentStatus !== 'PAID') {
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

      return updated;
    });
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
