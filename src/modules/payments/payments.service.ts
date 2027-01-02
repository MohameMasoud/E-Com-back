import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { createHash, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { ShippingService } from '../shipping/shipping.service';
import { PaymentProviderRegistry } from './registry/payment-provider.registry';

/**
 * Provider-agnostic Payment orchestration service.
 * Never imports MoyasarAdapter or Moyasar-specific fields directly.
 * All external provider HTTP calls run strictly OUTSIDE PostgreSQL transactions.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: PaymentProviderRegistry,
    private readonly inventoryService: InventoryService,
    private readonly shippingService: ShippingService,
  ) {}

  async initializeForOrder(input: {
    orderId: string;
    actorId?: string;
    guestPaymentToken?: string;
    idempotencyKey: string;
    callbackUrl: string;
    successUrl?: string;
    backUrl?: string;
    providerKey?: string;
  }) {
    // 1. Idempotency check (preserve consistent { payment, redirectUrl } response shape)
    const existing = await this.prisma.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: {
        attempts: { orderBy: { createdAt: 'desc' }, take: 1 },
        order: { select: { customerId: true, guestPaymentTokenHash: true } },
      },
    });
    if (existing) {
      if (!this.canAccessOrder(existing.order, input.actorId, input.guestPaymentToken)) {
        throw new NotFoundException('Order not found');
      }
      const latestPayload = existing.attempts[0]?.safePayload as { redirectUrl?: string | null } | null;
      return {
        payment: existing,
        redirectUrl: typeof latestPayload?.redirectUrl === 'string' ? latestPayload.redirectUrl : undefined,
      };
    }

    // 2. Load server-authoritative order (never trust frontend amounts)
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        orderNumber: true,
        customerId: true,
        guestPaymentTokenHash: true,
        countryCode: true,
        currencyCode: true,
        grandTotal: true,
        paymentStatus: true,
        guestEmail: true,
        guestPhone: true,
        shippingAddressSnap: true,
      },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (!this.canAccessOrder(order, input.actorId, input.guestPaymentToken)) {
      throw new NotFoundException('Order not found');
    }
    if (order.paymentStatus === 'PAID') {
      throw new ConflictException('Order is already paid');
    }

    const snapshot =
      order.shippingAddressSnap &&
      typeof order.shippingAddressSnap === 'object' &&
      !Array.isArray(order.shippingAddressSnap)
        ? (order.shippingAddressSnap as Record<string, unknown>)
        : {};
    const selectedProvider =
      typeof snapshot.paymentMethodKey === 'string' ? snapshot.paymentMethodKey.toLowerCase() : undefined;
    if (
      selectedProvider &&
      input.providerKey &&
      input.providerKey.toLowerCase() !== selectedProvider
    ) {
      throw new BadRequestException('Payment provider does not match the order payment method');
    }
    const provider = await this.registry.resolveForCountry(
      order.countryCode,
      input.providerKey ?? selectedProvider,
    );

    // 3. Persist pending payment record BEFORE external HTTP call
    const payment = await this.prisma.payment.create({
      data: {
        orderId: order.id,
        providerKey: provider.providerKey,
        idempotencyKey: input.idempotencyKey,
        amount: order.grandTotal,
        currencyCode: order.currencyCode,
        status: 'PENDING',
      },
    });

    // 4. External HTTP call OUTSIDE DB transaction
    try {
      const session = await provider.initializePayment({
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountDecimal: order.grandTotal.toFixed(2),
        currencyCode: order.currencyCode,
        description: `Order ${order.orderNumber}`,
        idempotencyKey: input.idempotencyKey,
        callbackUrl: input.callbackUrl,
        successUrl: input.successUrl,
        backUrl: input.backUrl,
        metadata: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          customerEmail: order.guestEmail ?? '',
          customerPhone: order.guestPhone ?? '',
          customerName:
            order.shippingAddressSnap &&
            typeof order.shippingAddressSnap === 'object' &&
            typeof (order.shippingAddressSnap as Record<string, unknown>).customerName === 'string'
              ? String((order.shippingAddressSnap as Record<string, unknown>).customerName)
              : '',
        },
      });

      const updated = await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          externalPaymentId: session.externalPaymentId,
          status: session.status,
          safeMetadata: session.safeMetadata as Prisma.InputJsonValue | undefined,
          attempts: {
            create: {
              externalAttemptId: session.externalPaymentId,
              status: 'INITIALIZED',
              safePayload: { redirectUrl: session.redirectUrl ?? null },
            },
          },
        },
      });

      return {
        payment: updated,
        redirectUrl: session.redirectUrl,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Payment initialization failed';
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'FAILED',
          attempts: {
            create: { status: 'INIT_FAILED', failureMessage: message },
          },
        },
      });
      throw err;
    }
  }

  private canAccessOrder(
    order: { customerId: string | null; guestPaymentTokenHash?: string | null },
    actorId?: string,
    guestPaymentToken?: string,
  ): boolean {
    if (order.customerId) return Boolean(actorId && order.customerId === actorId);
    if (!guestPaymentToken || !order.guestPaymentTokenHash) return false;
    const providedHash = createHash('sha256').update(guestPaymentToken).digest();
    const expectedHash = Buffer.from(order.guestPaymentTokenHash, 'hex');
    return (
      expectedHash.length === providedHash.length &&
      timingSafeEqual(expectedHash, providedHash)
    );
  }

  /**
   * Server-side payment verification (never trusts frontend redirect status).
   */
  async verifyExternalPayment(
    paymentId: string,
    externalPaymentId: string,
    actor?: { actorId: string; isAdmin: boolean },
  ) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { order: true },
    });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    if (
      actor &&
      !actor.isAdmin &&
      payment.order.customerId &&
      payment.order.customerId !== actor.actorId
    ) {
      throw new NotFoundException('Payment not found');
    }

    const provider = this.registry.getAdapter(payment.providerKey);
    // External HTTP call outside DB transaction
    const verification = await provider.verifyPayment(externalPaymentId);

    // Strictly verify amount and currency against server order record
    const expectedAmount = payment.order.grandTotal.toFixed(2);
    if (
      verification.status === 'PAID' &&
      (verification.verifiedAmountDecimal !== expectedAmount ||
        verification.currencyCode !== payment.order.currencyCode)
    ) {
      throw new ConflictException('Verified payment amount or currency does not match order');
    }

    return this.applyVerifiedStatus(
      payment.id,
      verification.externalPaymentId,
      verification.status,
      verification.safeMetadata,
      verification.failureReason,
    );
  }

  async handleWebhook(
    providerKey: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ) {
    const provider = this.registry.getAdapter(providerKey);
    const event = await provider.parseAndVerifyWebhook(headers, rawBody);

    // Deduplicate webhook strictly via UNIQUE(provider_key, external_event_id)
    try {
      await this.prisma.paymentWebhook.create({
        data: {
          providerKey: provider.providerKey,
          externalEventId: event.eventId,
          eventType: event.eventType,
          safePayload: event.safePayload as Prisma.InputJsonValue,
          processed: false,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return { duplicate: true, eventId: event.eventId };
      }
      throw err;
    }

    const invoiceId =
      typeof event.safePayload.invoiceId === 'string' ? event.safePayload.invoiceId : null;

    const payment = await this.prisma.payment.findFirst({
      where: {
        providerKey: provider.providerKey,
        OR: [
          { externalPaymentId: event.externalPaymentId },
          ...(invoiceId ? [{ externalPaymentId: invoiceId }] : []),
        ],
      },
      include: { order: true },
    });

    if (!payment) {
      await this.prisma.paymentWebhook.update({
        where: {
          providerKey_externalEventId: {
            providerKey: provider.providerKey,
            externalEventId: event.eventId,
          },
        },
        data: { errorMessage: 'Matching payment record not found' },
      });
      return { processed: false, eventId: event.eventId };
    }

    // Double-check verified amount when marking PAID
    if (
      event.status === 'PAID' &&
      ((event.verifiedAmountDecimal &&
        event.verifiedAmountDecimal !== payment.order.grandTotal.toFixed(2)) ||
        (event.currencyCode &&
          event.currencyCode.toUpperCase() !== payment.order.currencyCode.toUpperCase()))
    ) {
      await this.prisma.paymentWebhook.update({
        where: {
          providerKey_externalEventId: {
            providerKey: provider.providerKey,
            externalEventId: event.eventId,
          },
        },
        data: { errorMessage: 'Webhook amount or currency mismatch against order total' },
      });
      throw new ConflictException('Webhook amount mismatch');
    }

    await this.applyVerifiedStatus(
      payment.id,
      event.externalPaymentId,
      event.status,
      event.safePayload,
    );

    await this.prisma.paymentWebhook.update({
      where: {
        providerKey_externalEventId: {
          providerKey: provider.providerKey,
          externalEventId: event.eventId,
        },
      },
      data: { processed: true, processedAt: new Date() },
    });

    return { processed: true, eventId: event.eventId };
  }

  async createRefund(input: {
    paymentId: string;
    amountDecimal?: string;
    reason?: string;
    idempotencyKey: string;
    actorId: string;
  }) {
    const existing = await this.prisma.refund.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return existing;

    const payment = await this.prisma.payment.findUnique({
      where: { id: input.paymentId },
      include: { refunds: true },
    });
    if (!payment || !payment.externalPaymentId) {
      throw new NotFoundException('Refundable payment not found');
    }
    if (payment.status !== 'PAID' && payment.status !== 'PARTIALLY_REFUNDED') {
      throw new BadRequestException('Only paid or partially refunded payments can be refunded');
    }

    const refundedSoFar = payment.refunds
      .filter((r) => r.status === 'SUCCEEDED' || r.status === 'PROCESSING')
      .reduce((acc, r) => acc.add(r.amount), new Prisma.Decimal(0));
    const remaining = payment.amount.sub(refundedSoFar);
    const refundAmount = input.amountDecimal
      ? new Prisma.Decimal(input.amountDecimal)
      : remaining;

    if (refundAmount.lte(0) || refundAmount.gt(remaining)) {
      throw new BadRequestException('Refund amount exceeds remaining refundable balance');
    }

    const provider = this.registry.getAdapter(payment.providerKey);
    // External HTTP call outside DB transaction
    const result = await provider.refundPayment({
      externalPaymentId: payment.externalPaymentId,
      amountDecimal: input.amountDecimal,
      currencyCode: payment.currencyCode,
      idempotencyKey: input.idempotencyKey,
      reason: input.reason,
    });

    const isFullRefund = refundedSoFar.add(refundAmount).eq(payment.amount);

    return this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.create({
        data: {
          paymentId: payment.id,
          orderId: payment.orderId,
          externalRefundId: result.externalRefundId,
          idempotencyKey: input.idempotencyKey,
          amount: refundAmount,
          currencyCode: payment.currencyCode,
          reason: input.reason ?? null,
          status: result.status,
          processedAt: result.status === 'SUCCEEDED' ? new Date() : null,
        },
      });

      const nextPaymentStatus: PaymentStatus = isFullRefund ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: nextPaymentStatus },
      });
      await tx.order.update({
        where: { id: payment.orderId },
        data: { paymentStatus: nextPaymentStatus },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId: payment.orderId,
          domain: 'PAYMENT',
          fromStatus: payment.status,
          toStatus: nextPaymentStatus,
          note: input.reason ?? 'Refund processed',
          actorId: input.actorId,
        },
      });

      return refund;
    });
  }

  private async applyVerifiedStatus(
    paymentId: string,
    externalPaymentId: string,
    nextStatus: PaymentStatus,
    safeMetadata?: Record<string, unknown>,
    failureReason?: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { order: { include: { items: true } } },
      });
      if (!payment) throw new NotFoundException('Payment not found');

      // Guard against duplicate transition (e.g., webhook + redirect racing)
      if (payment.status === nextStatus) {
        return { payment, transitionedToPaid: false };
      }

      const prevStatus = payment.status;
      const updated = await tx.payment.update({
        where: { id: paymentId },
        data: {
          externalPaymentId,
          status: nextStatus,
          paidAt: nextStatus === 'PAID' ? new Date() : payment.paidAt,
          safeMetadata: safeMetadata as Prisma.InputJsonValue | undefined,
          attempts: {
            create: {
              externalAttemptId: externalPaymentId,
              status: nextStatus,
              failureMessage: failureReason ?? null,
              safePayload: safeMetadata as Prisma.InputJsonValue | undefined,
            },
          },
        },
      });

      await tx.order.update({
        where: { id: payment.orderId },
        data: {
          paymentStatus: nextStatus,
          ...(nextStatus === 'PAID' && payment.order.orderStatus === 'PENDING'
            ? { orderStatus: 'CONFIRMED' }
            : {}),
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: payment.orderId,
          domain: 'PAYMENT',
          fromStatus: prevStatus,
          toStatus: nextStatus,
          note: failureReason ?? 'Verified provider status update',
        },
      });

      // Commit reserved stock strictly once upon moving into PAID
      if (nextStatus === 'PAID' && prevStatus !== 'PAID') {
        for (const item of payment.order.items) {
          await this.inventoryService.commitReservedStock(
            {
              productId: item.variantId ? null : item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
              referenceId: payment.order.orderNumber,
            },
            tx,
          );
        }
      }

      // Release reserved stock if payment permanently failed or cancelled before capture
      if (
        (nextStatus === 'FAILED' || nextStatus === 'CANCELLED') &&
        prevStatus !== 'PAID' &&
        prevStatus !== 'FAILED' &&
        prevStatus !== 'CANCELLED'
      ) {
        for (const item of payment.order.items) {
          await this.inventoryService.releaseReservedStock(
            {
              productId: item.variantId ? null : item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
              referenceId: payment.order.orderNumber,
            },
            tx,
          );
        }
      }

      return { payment: updated, transitionedToPaid: nextStatus === 'PAID' && prevStatus !== 'PAID' };
    });

    // External Aramex SOAP call MUST run strictly outside the DB transaction.
    if (result.transitionedToPaid) {
      await this.shippingService.autoCreateAramexShipmentForOrder(
        result.payment.orderId,
        'PAYMENT_PAID',
        'SYSTEM_PAYMENT_WEBHOOK',
      );
    }

    return result.payment;
  }
}
