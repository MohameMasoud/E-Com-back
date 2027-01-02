import { BadRequestException } from '@nestjs/common';
import {
  defaultAramexSettings,
  ShippingConfigService,
  type ShippingConfigAdmin,
} from '../src/modules/shipping/shipping-config.service';
import type { PrismaService } from '../src/database/prisma.service';

describe('Shipping country visibility', () => {
  const buildService = (isActive: boolean, enabledShippingProviders: string[]) => {
    const prisma = {
      country: {
        findUnique: jest.fn().mockResolvedValue({ isActive, enabledShippingProviders }),
      },
    } as unknown as PrismaService;
    const adapter = (providerKey: string) => ({ providerKey }) as never;
    const service = new ShippingConfigService(
      prisma,
      {} as never,
      adapter('aramex'),
    );

    return { service, prisma };
  };

  it('only returns carriers enabled for the selected active country', async () => {
    const { service } = buildService(true, ['aramex']);
    jest.spyOn(service, 'getAdminConfig').mockResolvedValue({
      mode: 'carrier',
      manual: {
        enabled: false,
        labelAr: 'Manual',
        labelEn: 'Manual',
        flatRate: 10,
        freeShippingThreshold: null,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
      },
      carriers: [
        {
          key: 'aramex',
          nameAr: 'Aramex',
          nameEn: 'Aramex',
          enabled: true,
          isDefault: true,
          mode: 'live',
          flatRate: 10,
          freeShippingThreshold: null,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          configuredOnBackend: true,
          maskedKeyHints: {},
          validationStatus: 'VALID',
          validationMessage: null,
          validatedAt: null,
        },
      ],
      aramexSettings: defaultAramexSettings('EG'),
    } satisfies ShippingConfigAdmin);

    const result = await service.getPublicConfig('EG');

    expect(result.carriers.map((carrier) => carrier.key)).toEqual(['aramex']);
    expect(result.manual.enabled).toBe(false);
  });

  it('rejects shipping configuration for inactive countries', async () => {
    const { service } = buildService(false, ['manual']);

    await expect(service.getPublicConfig('EG')).rejects.toThrow(BadRequestException);
  });
});
