import { BadRequestException } from '@nestjs/common';
import { PaymentGatewaysService } from '../src/modules/payments/payment-gateways.service';
import type { PrismaService } from '../src/database/prisma.service';

describe('Payment country visibility', () => {
  const buildService = (country: { code: string; isActive: boolean } | null) => {
    const prisma = {
      country: {
        findUnique: jest.fn().mockResolvedValue(country),
        update: jest.fn().mockResolvedValue(undefined),
      },
    } as unknown as PrismaService;

    return {
      service: new PaymentGatewaysService(prisma, {} as never, {} as never),
      prisma,
    };
  };

  it('updates only the selected active country provider list', async () => {
    const { service, prisma } = buildService({ code: 'SA', isActive: true });

    await expect(service.updateCountryProviders('sa', ['Moyasar', 'stc_pay'])).resolves.toEqual({
      code: 'SA',
      enabledPaymentProviders: ['moyasar', 'stcpay'],
    });

    expect(prisma.country.update).toHaveBeenCalledWith({
      where: { code: 'SA' },
      data: { enabledPaymentProviders: ['moyasar', 'stcpay'] },
    });
  });

  it('rejects XPay for countries other than Egypt', async () => {
    const { service, prisma } = buildService({ code: 'SA', isActive: true });

    await expect(service.updateCountryProviders('SA', ['xpay'])).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.country.update).not.toHaveBeenCalled();
  });

  it('rejects Saudi online gateways for Egypt', async () => {
    const { service, prisma } = buildService({ code: 'EG', isActive: true });

    await expect(service.updateCountryProviders('EG', ['tap'])).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.country.update).not.toHaveBeenCalled();
  });

  it('rejects providers for inactive countries', async () => {
    const { service, prisma } = buildService({ code: 'EG', isActive: false });

    await expect(service.updateCountryProviders('EG', ['xpay'])).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.country.update).not.toHaveBeenCalled();
  });
});
