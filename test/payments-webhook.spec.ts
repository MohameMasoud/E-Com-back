import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../src/config/env.validation';
import { MoyasarAdapter } from '../src/modules/payments/adapters/moyasar/moyasar.adapter';
import { MoyasarClient } from '../src/modules/payments/adapters/moyasar/moyasar.client';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../src/modules/payments/utils/money.util';

describe('Moyasar Adapter & Webhook Security (Phase 8 Unit Suite)', () => {
  const createAdapter = (appEnv: 'development' | 'production' = 'development') => {
    const config = {
      get: (key: keyof AppEnv) => {
        const map: Partial<Record<keyof AppEnv, unknown>> = {
          APP_ENV: appEnv,
          MOYASAR_SECRET_KEY: 'sk_test_example_key',
          MOYASAR_WEBHOOK_SECRET: 'whsec_test_exact_token',
        };
        return map[key];
      },
    } as unknown as ConfigService<AppEnv, true>;
    return new MoyasarAdapter(config, new MoyasarClient());
  };

  it('converts SAR to Halalas and back with zero float drift', () => {
    expect(decimalToMinorUnits('0.10', 2)).toBe(10);
    expect(decimalToMinorUnits('19.99', 2)).toBe(1999);
    expect(decimalToMinorUnits('1000.05', 2)).toBe(100005);
    expect(minorUnitsToDecimalString(1999, 2)).toBe('19.99');
    expect(minorUnitsToDecimalString(10, 2)).toBe('0.10');
  });

  it('verifies webhook secret_token and strips it before returning safePayload', async () => {
    const adapter = createAdapter('development');
    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_test_001',
        type: 'payment_paid',
        live: false,
        secret_token: 'whsec_test_exact_token',
        data: {
          id: 'pay_test_123',
          invoice_id: 'inv_test_456',
          status: 'paid',
          amount: 19900,
          currency: 'SAR',
        },
      }),
    );

    const parsed = await adapter.parseAndVerifyWebhook({}, rawBody);
    expect(parsed.eventId).toBe('evt_test_001');
    expect(parsed.status).toBe('PAID');
    expect(parsed.verifiedAmountDecimal).toBe('199.00');
    expect(JSON.stringify(parsed.safePayload)).not.toContain('whsec_test_exact_token');
  });

  it('rejects webhooks with invalid secret_token', async () => {
    const adapter = createAdapter('development');
    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_bad_001',
        type: 'payment_paid',
        live: false,
        secret_token: 'wrong_token',
        data: { id: 'pay_test_123', status: 'paid', amount: 19900, currency: 'SAR' },
      }),
    );

    await expect(adapter.parseAndVerifyWebhook({}, rawBody)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects live webhook events inside non-production environment', async () => {
    const adapter = createAdapter('development');
    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_live_mismatch',
        type: 'payment_paid',
        live: true,
        secret_token: 'whsec_test_exact_token',
        data: { id: 'pay_live_123', status: 'paid', amount: 19900, currency: 'SAR' },
      }),
    );

    await expect(adapter.parseAndVerifyWebhook({}, rawBody)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
