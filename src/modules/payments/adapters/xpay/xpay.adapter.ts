import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PaymentStatus } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import type { AppEnv } from '../../../../config/env.validation';
import type {
  InitializePaymentInput,
  PaymentProvider,
  PaymentSessionResult,
  PaymentVerificationResult,
  RefundRequestInput,
  RefundResult,
  WebhookEventResult,
} from '../../contracts/payment-provider.interface';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../utils/money.util';
import { XPayClient, type XPayCheckoutSessionResponse } from './xpay.client';

interface XPayWebhookBody {
  id?: string;
  type?: string;
  livemode?: boolean;
  data?: { object?: XPayCheckoutSessionResponse };
}

@Injectable()
export class XPayAdapter implements PaymentProvider {
  readonly providerKey = 'xpay';

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly client: XPayClient,
  ) {}

  private get secretKey(): string {
    return this.config.get('XPAY_SECRET_KEY', { infer: true });
  }

  private get webhookSecret(): string {
    return this.config.get('XPAY_WEBHOOK_SECRET', { infer: true });
  }

  validateConfiguration(): { valid: boolean; issues: string[] } {
    const issues: string[] = [];
    if (!this.secretKey) issues.push('XPAY_SECRET_KEY is missing');
    if (!this.webhookSecret) issues.push('XPAY_WEBHOOK_SECRET is missing');
    return { valid: issues.length === 0, issues };
  }

  isAvailableForCountry(countryCode: string): boolean {
    return countryCode.toUpperCase() === 'EG';
  }

  private mapStatus(paymentStatus: string, sessionStatus?: string): PaymentStatus {
    if (paymentStatus === 'paid') return 'PAID';
    if (sessionStatus === 'expired') return 'CANCELLED';
    return 'PENDING';
  }

  async initializePayment(input: InitializePaymentInput): Promise<PaymentSessionResult> {
    if (input.currencyCode.toUpperCase() !== 'EGP') {
      throw new BadRequestException('XPay only supports EGP orders');
    }
    const amountMinorUnits = decimalToMinorUnits(input.amountDecimal, 2);
    const session = await this.client.createCheckoutSession(this.secretKey, {
      mode: 'payment',
      uiMode: 'hosted',
      currency: 'EGP',
      lineItems: [
        {
          priceData: {
            currency: 'EGP',
            unitAmount: amountMinorUnits,
            productData: { name: input.description },
          },
          quantity: 1,
        },
      ],
      afterCompletion: {
        type: 'redirect',
        redirect: { url: input.successUrl ?? input.callbackUrl },
      },
      cancelUrl: input.backUrl ?? input.callbackUrl,
      customerDetails: {
        email: input.metadata?.customerEmail,
        name: input.metadata?.customerName,
        phone: input.metadata?.customerPhone,
      },
      metadata: {
        orderId: input.orderId,
        orderNumber: input.orderNumber,
        idempotencyKey: input.idempotencyKey,
      },
      locale: 'ar',
    });

    if (!session.id || !session.url) {
      throw new BadRequestException('XPay did not return a hosted checkout URL');
    }
    return {
      providerKey: this.providerKey,
      externalPaymentId: session.id,
      status: this.mapStatus(session.paymentStatus, session.status),
      redirectUrl: session.url,
      safeMetadata: { sessionStatus: session.status },
    };
  }

  async verifyPayment(externalPaymentId: string): Promise<PaymentVerificationResult> {
    const session = await this.client.getCheckoutSession(this.secretKey, externalPaymentId);
    return {
      providerKey: this.providerKey,
      externalPaymentId: session.id,
      status: this.mapStatus(session.paymentStatus, session.status),
      verifiedAmountDecimal: minorUnitsToDecimalString(session.amountTotal, 2),
      currencyCode: session.currency.toUpperCase(),
      rawStatus: session.paymentStatus,
      safeMetadata: { sessionStatus: session.status },
    };
  }

  async parseAndVerifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<WebhookEventResult> {
    const rawHeader = headers['xpay-signature'] ?? headers['XPay-Signature'];
    const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!header || !this.webhookSecret) {
      throw new UnauthorizedException('XPay webhook signature is missing or not configured');
    }

    const fields = new Map(
      header.split(',').map((part) => {
        const [key, ...valueParts] = part.trim().split('=');
        return [key, valueParts.join('=')];
      }),
    );
    const timestamp = fields.get('t');
    const received = fields.get('v1');
    const timestampNumber = Number(timestamp);
    if (
      !timestamp ||
      !/^\d+$/.test(timestamp) ||
      !received ||
      !/^[a-f0-9]{64}$/i.test(received) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampNumber) > 300
    ) {
      throw new UnauthorizedException('Invalid or expired XPay webhook signature');
    }

    const expected = createHmac('sha256', this.webhookSecret)
      .update(`${timestamp}.${rawBody.toString('utf8')}`)
      .digest('hex');
    const expectedBytes = Buffer.from(expected, 'hex');
    const receivedBytes = Buffer.from(received, 'hex');
    if (
      expectedBytes.length !== receivedBytes.length ||
      !timingSafeEqual(expectedBytes, receivedBytes)
    ) {
      throw new UnauthorizedException('Invalid XPay webhook signature');
    }

    let event: XPayWebhookBody;
    try {
      event = JSON.parse(rawBody.toString('utf8')) as XPayWebhookBody;
    } catch {
      throw new BadRequestException('Invalid XPay webhook JSON payload');
    }
    const session = event.data?.object;
    if (!event.id || !event.type || !session?.id || !session.currency) {
      throw new BadRequestException('Incomplete XPay webhook payload');
    }

    if (this.secretKey.startsWith('sk_live_') && event.livemode === false) {
      throw new UnauthorizedException('XPay webhook mode does not match the live API key');
    }
    if (this.secretKey.startsWith('sk_test_') && event.livemode === true) {
      throw new UnauthorizedException('XPay webhook mode does not match the test API key');
    }

    const status =
      event.type === 'checkout.session.async_payment_failed'
        ? 'FAILED'
        : this.mapStatus(session.paymentStatus, session.status);
    return {
      eventId: event.id,
      eventType: event.type,
      externalPaymentId: session.id,
      status,
      verifiedAmountDecimal:
        typeof session.amountTotal === 'number'
          ? minorUnitsToDecimalString(session.amountTotal, 2)
          : undefined,
      currencyCode: session.currency.toUpperCase(),
      safePayload: {
        invoiceId: session.id,
        sessionStatus: session.status,
        paymentStatus: session.paymentStatus,
        amountTotal: session.amountTotal,
        currency: session.currency,
      },
    };
  }

  refundPayment(_input: RefundRequestInput): Promise<RefundResult> {
    throw new BadRequestException('XPay refunds are not available through this integration');
  }
}
