import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PaymentsService } from '../src/modules/payments/payments.service';
import type { PaymentProviderRegistry } from '../src/modules/payments/registry/payment-provider.registry';
import type { InventoryService } from '../src/modules/inventory/inventory.service';
import type { ShippingService } from '../src/modules/shipping/shipping.service';
import type { PrismaService } from '../src/database/prisma.service';

describe('PaymentsService Integration Safeguards (Phase 8 Unit Suite)', () => {
  const buildService = (overrides?: Partial<PrismaService>) => {
    const prisma = {
      payment: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      order: {
        findUnique: jest.fn(),
      },
      ...overrides,
    } as unknown as PrismaService;

    const registry = {
      getAdapter: jest.fn(),
      resolveForCountry: jest.fn(),
    } as unknown as PaymentProviderRegistry;

    const inventoryService = {
      commitReservedStock: jest.fn(),
      releaseReservedStock: jest.fn(),
    } as unknown as InventoryService;

    const shippingService = {
      autoCreateAramexShipmentForOrder: jest.fn().mockResolvedValue({ created: false, skipped: true }),
    } as unknown as ShippingService;

    return {
      service: new PaymentsService(prisma, registry, inventoryService, shippingService),
      prisma,
      registry,
      shippingService,
    };
  };

  it('returns consistent { payment, redirectUrl } shape on idempotent retry', async () => {
    const { service, prisma } = buildService();
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue({
      id: 'pay-uuid-1',
      status: 'PENDING',
      attempts: [{ safePayload: { redirectUrl: 'https://checkout.example.com/inv_1' } }],
      order: { customerId: 'cust-1', guestPaymentTokenHash: null },
    });

    const result = await service.initializeForOrder({
      orderId: 'order-uuid-1',
      actorId: 'cust-1',
      idempotencyKey: 'idem-key-123456',
      callbackUrl: 'https://store.example.com/ar/payment/result',
    });

    expect(result.payment.id).toBe('pay-uuid-1');
    expect(result.redirectUrl).toBe('https://checkout.example.com/inv_1');
  });

  it('requires the guest payment capability token before reusing a guest payment session', async () => {
    const { service, prisma } = buildService();
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue({
      id: 'pay-guest-1',
      status: 'PENDING',
      attempts: [],
      order: {
        customerId: null,
        guestPaymentTokenHash:
          'c7eec59e708f2f3786f0d4012e9fa8d4a0f4bb62a0d4c8070b44198b94c5b571',
      },
    });

    await expect(
      service.initializeForOrder({
        orderId: 'order-guest-1',
        guestPaymentToken: 'wrong-token',
        idempotencyKey: 'idem-guest-123456',
        callbackUrl: 'https://store.example.com/payment/return',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('blocks one customer from verifying another customer payment', async () => {
    const { service, prisma } = buildService();
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue({
      id: 'pay-uuid-2',
      providerKey: 'moyasar',
      order: {
        customerId: 'owner-customer',
        grandTotal: new Prisma.Decimal('100.00'),
        currencyCode: 'SAR',
      },
    });

    await expect(
      service.verifyExternalPayment('pay-uuid-2', 'ext_123', {
        actorId: 'attacker-customer',
        isAdmin: false,
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects PAID verification when verified amount does not match server order grandTotal', async () => {
    const { service, prisma, registry } = buildService();
    (prisma.payment.findUnique as jest.Mock).mockResolvedValue({
      id: 'pay-uuid-3',
      providerKey: 'moyasar',
      order: {
        customerId: 'owner-customer',
        grandTotal: new Prisma.Decimal('250.00'),
        currencyCode: 'SAR',
      },
    });
    (registry.getAdapter as jest.Mock).mockReturnValue({
      verifyPayment: jest.fn().mockResolvedValue({
        externalPaymentId: 'ext_123',
        status: 'PAID',
        verifiedAmountDecimal: '10.00',
        currencyCode: 'SAR',
      }),
    });

    await expect(
      service.verifyExternalPayment('pay-uuid-3', 'ext_123', {
        actorId: 'owner-customer',
        isAdmin: false,
      }),
    ).rejects.toThrow(ConflictException);
  });
});
