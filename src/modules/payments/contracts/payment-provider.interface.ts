import type { PaymentStatus } from '@prisma/client';

export interface InitializePaymentInput {
  orderId: string;
  orderNumber: string;
  amountDecimal: string;
  currencyCode: string;
  description: string;
  idempotencyKey: string;
  callbackUrl: string;
  successUrl?: string;
  backUrl?: string;
  metadata?: Record<string, string>;
}

export interface PaymentSessionResult {
  providerKey: string;
  externalPaymentId: string;
  externalInvoiceId?: string;
  status: PaymentStatus;
  redirectUrl?: string;
  safeMetadata?: Record<string, unknown>;
}

export interface PaymentVerificationResult {
  providerKey: string;
  externalPaymentId: string;
  status: PaymentStatus;
  verifiedAmountDecimal: string;
  currencyCode: string;
  rawStatus: string;
  failureReason?: string;
  safeMetadata?: Record<string, unknown>;
}

export interface WebhookEventResult {
  eventId: string;
  eventType: string;
  externalPaymentId: string;
  status: PaymentStatus;
  verifiedAmountDecimal?: string;
  currencyCode?: string;
  safePayload: Record<string, unknown>;
}

export interface RefundRequestInput {
  externalPaymentId: string;
  amountDecimal?: string; // Omit for full refund
  currencyCode: string;
  idempotencyKey: string;
  reason?: string;
}

export interface RefundResult {
  externalRefundId: string;
  status: 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
  refundedAmountDecimal: string;
}

export interface PaymentProvider {
  readonly providerKey: string;
  validateConfiguration(): { valid: boolean; issues: string[] };
  isAvailableForCountry(countryCode: string): boolean;
  initializePayment(input: InitializePaymentInput): Promise<PaymentSessionResult>;
  verifyPayment(externalPaymentId: string): Promise<PaymentVerificationResult>;
  parseAndVerifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<WebhookEventResult>;
  refundPayment(input: RefundRequestInput): Promise<RefundResult>;
}
