import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import type { AppEnv } from '../src/config/env.validation';
import { XPayAdapter } from '../src/modules/payments/adapters/xpay/xpay.adapter';
import { XPayClient } from '../src/modules/payments/adapters/xpay/xpay.client';

describe('XPay Egypt payment adapter', () => {
  const createAdapter = (clientOverride?: Partial<XPayClient>) => {
    const config = {
      get: (key: keyof AppEnv) => {
        const values: Partial<Record<keyof AppEnv, unknown>> = {
          XPAY_SECRET_KEY: 'sk_test_example',
          XPAY_WEBHOOK_SECRET: 'whsec_test_example',
        };
        return values[key];
      },
    } as unknown as ConfigService<AppEnv, true>;
    const client = {
      createCheckoutSession: jest.fn(),
      getCheckoutSession: jest.fn(),
      ...clientOverride,
    } as unknown as XPayClient;
    return { adapter: new XPayAdapter(config, client), client };
  };

  it('is only available for Egypt and rejects non-EGP sessions', async () => {
    const { adapter } = createAdapter();
    expect(adapter.isAvailableForCountry('EG')).toBe(true);
    expect(adapter.isAvailableForCountry('SA')).toBe(false);
    await expect(
      adapter.initializePayment({
        orderId: 'order-1',
        orderNumber: 'ORD-1',
        amountDecimal: '10.00',
        currencyCode: 'SAR',
        description: 'Order ORD-1',
        idempotencyKey: 'idem-12345678',
        callbackUrl: 'https://store.example/return',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates a hosted session using EGP minor units', async () => {
    const { adapter, client } = createAdapter();
    (client.createCheckoutSession as jest.Mock).mockResolvedValue({
      id: 'cs_test_1',
      url: 'https://checkout.xpay.app/c/cs_test_1',
      status: 'open',
      paymentStatus: 'unpaid',
      amountTotal: 12345,
      currency: 'EGP',
    });

    const result = await adapter.initializePayment({
      orderId: 'order-1',
      orderNumber: 'ORD-1',
      amountDecimal: '123.45',
      currencyCode: 'EGP',
      description: 'Order ORD-1',
      idempotencyKey: 'idem-12345678',
      callbackUrl: 'https://store.example/return',
    });
    const payload = (client.createCheckoutSession as jest.Mock).mock.calls[0][1] as {
      lineItems: Array<{ priceData: { currency: string; unitAmount: number } }>;
    };

    expect(payload.lineItems[0].priceData).toEqual({ currency: 'EGP', unitAmount: 12345, productData: { name: 'Order ORD-1' } });
    expect(result.redirectUrl).toBe('https://checkout.xpay.app/c/cs_test_1');
  });

  it('verifies the raw-body HMAC and converts paid webhook amount', async () => {
    const { adapter } = createAdapter();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_1',
        type: 'checkout.session.completed',
        livemode: false,
        data: {
          object: {
            id: 'cs_test_1',
            status: 'complete',
            paymentStatus: 'paid',
            amountTotal: 12345,
            currency: 'EGP',
          },
        },
      }),
    );
    const signature = createHmac('sha256', 'whsec_test_example')
      .update(`${timestamp}.${rawBody.toString('utf8')}`)
      .digest('hex');
    const result = await adapter.parseAndVerifyWebhook(
      { 'xpay-signature': `t=${timestamp},v1=${signature}` },
      rawBody,
    );

    expect(result.status).toBe('PAID');
    expect(result.verifiedAmountDecimal).toBe('123.45');
    expect(result.currencyCode).toBe('EGP');
  });

  it('rejects invalid XPay signatures', async () => {
    const { adapter } = createAdapter();
    await expect(
      adapter.parseAndVerifyWebhook(
        { 'xpay-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` },
        Buffer.from('{}'),
      ),
    ).rejects.toThrow(UnauthorizedException);
  });
});
