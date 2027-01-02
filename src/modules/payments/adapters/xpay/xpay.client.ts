import { BadGatewayException, Injectable } from '@nestjs/common';

const XPAY_API_BASE = 'https://api.xpay.app';

export interface XPayCheckoutSessionResponse {
  id: string;
  url?: string | null;
  status: string;
  paymentStatus: string;
  amountTotal: number;
  currency: string;
  livemode?: boolean;
}

@Injectable()
export class XPayClient {
  async createCheckoutSession(
    secretKey: string,
    payload: Record<string, unknown>,
  ): Promise<XPayCheckoutSessionResponse> {
    const response = await fetch(`${XPAY_API_BASE}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new BadGatewayException(`XPay checkout session creation failed (HTTP ${response.status})`);
    }
    return (await response.json()) as XPayCheckoutSessionResponse;
  }

  async getCheckoutSession(
    secretKey: string,
    sessionId: string,
  ): Promise<XPayCheckoutSessionResponse> {
    const response = await fetch(
      `${XPAY_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
        },
      },
    );

    if (!response.ok) {
      throw new BadGatewayException(`XPay checkout session lookup failed (HTTP ${response.status})`);
    }
    return (await response.json()) as XPayCheckoutSessionResponse;
  }
}
