import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

@Injectable()
export class AramexShippingProvider extends BaseCarrierShippingAdapter {
  readonly metadata: CarrierMetadata = {
    key: 'aramex',
    nameAr: 'أرامكس (Aramex)',
    nameEn: 'Aramex',
    trackingPrefix: 'AMX',
    requiredEnvKeys: [
      'ARAMEX_USERNAME',
      'ARAMEX_PASSWORD',
      'ARAMEX_ACCOUNT_NUMBER',
      'ARAMEX_ACCOUNT_PIN',
      'ARAMEX_ACCOUNT_ENTITY',
    ],
  };

  constructor(prisma: PrismaService, config: ConfigService<AppEnv, true>) {
    super(prisma, config);
  }
}
