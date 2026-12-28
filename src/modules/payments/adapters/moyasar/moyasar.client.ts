import { BadGatewayException, Injectable } from '@nestjs/common';

const MOYASAR_API_BASE = 'https://api.moyasar.com/v1';

export interface MoyasarInvoiceRequest {
  amount: number; // Positive integer in minor units (halalas for SAR)
  currency: string;
  description: string;
  callback_url?: string;
  success_url?: string;
  back_url?: string;
  metadata?: Record<string, string>;
}

export interface MoyasarInvoiceResponse {
  id: string;
  status: string;
  amount: number;
  currency: string;
  url: string;
  description: string;
  metadata?: Record<string, string>;
}

export interface MoyasarPaymentResponse {
  id: string;
  status: string;
  amount: number;
  fee?: number;
  currency: string;
  refunded?: number;
  captured?: number;
  description?: string;
  invoice_id?: string | null;
  created_at?: string;
  updated_at?: string;
  metadata?: Record<string, string>;
  source?: {
    type?: string;
    company?: string;
    message?: string;
    reference_number?: string;
  };
}

/**
 * Official Moyasar REST API HTTP client (docs.moyasar.com).
 * Uses HTTP Basic Auth with MOYASAR_SECRET_KEY as username and empty password.
 * NEVER wrap calls to this client inside a PostgreSQL transaction.
 */
@Injectable()
export class MoyasarClient {
  private buildAuthHeader(secretKey: string): string {
    const encoded = Buffer.from(`${secretKey}:`).toString('base64');
    return `Basic ${encoded}`;
  }

  async createInvoice(
    secretKey: string,
    payload: MoyasarInvoiceRequest,
  ): Promise<MoyasarInvoiceResponse> {
    const res = await fetch(`${MOYASAR_API_BASE}/invoices`, {
      method: 'POST',
      headers: {
        Authorization: this.buildAuthHeader(secretKey),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new BadGatewayException(`Moyasar invoice creation failed (HTTP ${res.status})`);
    }
    return (await res.json()) as MoyasarInvoiceResponse;
  }

  async fetchPayment(secretKey: string, paymentId: string): Promise<MoyasarPaymentResponse> {
    const res = await fetch(`${MOYASAR_API_BASE}/payments/${encodeURIComponent(paymentId)}`, {
      method: 'GET',
      headers: {
        Authorization: this.buildAuthHeader(secretKey),
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new BadGatewayException(`Moyasar fetch payment failed (HTTP ${res.status})`);
    }
    return (await res.json()) as MoyasarPaymentResponse;
  }

  async refundPayment(
    secretKey: string,
    paymentId: string,
    amountMinorUnits?: number,
  ): Promise<MoyasarPaymentResponse> {
    const res = await fetch(
      `${MOYASAR_API_BASE}/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: this.buildAuthHeader(secretKey),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: amountMinorUnits !== undefined ? JSON.stringify({ amount: amountMinorUnits }) : undefined,
      },
    );

    if (!res.ok) {
      throw new BadGatewayException(`Moyasar refund failed (HTTP ${res.status})`);
    }
    return (await res.json()) as MoyasarPaymentResponse;
  }
}
