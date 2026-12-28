import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PaymentStatus } from '@prisma/client';
import { timingSafeEqual } from 'crypto';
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
import { MoyasarClient } from './moyasar.client';

interface MoyasarWebhookBody {
  id?: string;
  type?: string;
  secret_token?: string;
  live?: boolean;
  data?: {
    id?: string;
    status?: string;
    amount?: number;
    currency?: string;
    refunded?: number;
    invoice_id?: string | null;
    metadata?: Record<string, string>;
    source?: {
      type?: string;
      company?: string;
      message?: string;
      reference_number?: string;
    };
  };
}

/**
 * Moyasar Adapter — sole initial payment provider for Saudi Arabia (SA / SAR).
 * Strictly isolated inside PaymentsModule.
 */
@Injectable()
export class MoyasarAdapter implements PaymentProvider {
  readonly providerKey = 'moyasar';

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly client: MoyasarClient,
  ) {}

  private get secretKey(): string {
    return this.config.get('MOYASAR_SECRET_KEY', { infer: true });
  }

  private get webhookSecret(): string {
    return this.config.get('MOYASAR_WEBHOOK_SECRET', { infer: true });
  }

  validateConfiguration(): { valid: boolean; issues: string[] } {
    const issues: string[] = [];
    if (!this.secretKey) issues.push('MOYASAR_SECRET_KEY is missing');
    if (!this.webhookSecret) issues.push('MOYASAR_WEBHOOK_SECRET is missing');
    return { valid: issues.length === 0, issues };
  }

  isAvailableForCountry(countryCode: string): boolean {
    return countryCode.toUpperCase() === 'SA';
  }

  private mapStatus(rawStatus: string, amount?: number, refunded?: number): PaymentStatus {
    const normalized = rawStatus.toLowerCase();
    if (normalized === 'paid' || normalized === 'captured') {
      if (typeof refunded === 'number' && refunded > 0) {
        if (typeof amount === 'number' && refunded < amount) {
          return 'PARTIALLY_REFUNDED';
        }
        return 'REFUNDED';
      }
      return 'PAID';
    }
    if (normalized === 'initiated' || normalized === 'authorized') return 'PROCESSING';
    if (normalized === 'refunded') return 'REFUNDED';
    if (normalized === 'voided' || normalized === 'expired') return 'CANCELLED';
    if (normalized === 'failed') return 'FAILED';
    return 'PENDING';
  }

  private safeCompareSecret(provided: string, expected: string): boolean {
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  async initializePayment(input: InitializePaymentInput): Promise<PaymentSessionResult> {
    const amountMinorUnits = decimalToMinorUnits(input.amountDecimal, 2);

    // Official Moyasar hosted invoice endpoint (POST /v1/invoices)
    const invoice = await this.client.createInvoice(this.secretKey, {
      amount: amountMinorUnits,
      currency: input.currencyCode.toUpperCase(),
      description: input.description,
      callback_url: input.callbackUrl,
      success_url: input.successUrl,
      back_url: input.backUrl,
      metadata: {
        order_id: input.orderId,
        order_number: input.orderNumber,
        idempotency_key: input.idempotencyKey,
        ...(input.metadata ?? {}),
      },
    });

    return {
      providerKey: this.providerKey,
      externalPaymentId: invoice.id,
      externalInvoiceId: invoice.id,
      status: 'PENDING',
      redirectUrl: invoice.url,
      safeMetadata: { invoiceStatus: invoice.status },
    };
  }

  async verifyPayment(externalPaymentId: string): Promise<PaymentVerificationResult> {
    const payment = await this.client.fetchPayment(this.secretKey, externalPaymentId);
    const status = this.mapStatus(payment.status, payment.amount, payment.refunded);

    return {
      providerKey: this.providerKey,
      externalPaymentId: payment.id,
      status,
      verifiedAmountDecimal: minorUnitsToDecimalString(payment.amount, 2),
      currencyCode: payment.currency.toUpperCase(),
      rawStatus: payment.status,
      failureReason: status === 'FAILED' ? payment.source?.message : undefined,
      safeMetadata: {
        invoiceId: payment.invoice_id ?? null,
        sourceType: payment.source?.type ?? null,
        company: payment.source?.company ?? null,
        referenceNumber: payment.source?.reference_number ?? null,
      },
    };
  }

  /**
   * Per official docs.moyasar.com webhook contract:
   * - secret_token is sent inside the JSON body (not an HMAC header).
   * - Verify with constant-time comparison and validate live flag against APP_ENV.
   * - Strip secret_token before returning safePayload for database audit logging.
   */
  async parseAndVerifyWebhook(
    _headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<WebhookEventResult> {
    if (!this.webhookSecret) {
      throw new UnauthorizedException('Webhook secret is not configured');
    }

    let parsed: MoyasarWebhookBody;
    try {
      parsed = JSON.parse(rawBody.toString('utf8')) as MoyasarWebhookBody;
    } catch {
      throw new BadRequestException('Invalid webhook JSON payload');
    }

    if (!parsed.secret_token || !this.safeCompareSecret(parsed.secret_token, this.webhookSecret)) {
      throw new UnauthorizedException('Invalid Moyasar webhook secret token');
    }

    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';
    if (typeof parsed.live === 'boolean' && parsed.live !== isProd) {
      throw new UnauthorizedException('Webhook mode mismatch (live vs test environment)');
    }

    if (!parsed.id || !parsed.type || !parsed.data?.id) {
      throw new BadRequestException('Incomplete Moyasar webhook payload');
    }

    const status = this.mapStatus(
      parsed.data.status ?? parsed.type.replace('payment_', ''),
      parsed.data.amount,
      parsed.data.refunded,
    );

    return {
      eventId: parsed.id,
      eventType: parsed.type,
      externalPaymentId: parsed.data.id,
      status,
      verifiedAmountDecimal:
        typeof parsed.data.amount === 'number'
          ? minorUnitsToDecimalString(parsed.data.amount, 2)
          : undefined,
      currencyCode: parsed.data.currency?.toUpperCase(),
      safePayload: {
        id: parsed.id,
        type: parsed.type,
        live: parsed.live ?? false,
        paymentId: parsed.data.id,
        invoiceId: parsed.data.invoice_id ?? null,
        status: parsed.data.status ?? null,
        amount: parsed.data.amount ?? null,
        currency: parsed.data.currency ?? null,
        sourceType: parsed.data.source?.type ?? null,
        company: parsed.data.source?.company ?? null,
        metadata: parsed.data.metadata ?? null,
      },
    };
  }

  async refundPayment(input: RefundRequestInput): Promise<RefundResult> {
    const amountMinorUnits = input.amountDecimal
      ? decimalToMinorUnits(input.amountDecimal, 2)
      : undefined;

    const result = await this.client.refundPayment(
      this.secretKey,
      input.externalPaymentId,
      amountMinorUnits,
    );

    const refundedMinor = result.refunded ?? amountMinorUnits ?? result.amount;
    return {
      externalRefundId: `${result.id}-refund-${refundedMinor}`,
      status: result.status === 'refunded' || (result.refunded ?? 0) > 0 ? 'SUCCEEDED' : 'PROCESSING',
      refundedAmountDecimal: minorUnitsToDecimalString(refundedMinor, 2),
    };
  }
}
