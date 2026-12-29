import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

@Injectable()
export class DhlShippingProvider extends BaseCarrierShippingAdapter {
  readonly metadata: CarrierMetadata = {
    key: 'dhl',
    nameAr: 'دي إتش إل (DHL)',
    nameEn: 'DHL Express',
    trackingPrefix: 'DHL',
    requiredEnvKeys: ['DHL_API_KEY', 'DHL_API_SECRET', 'DHL_ACCOUNT_NUMBER'],
  };

  constructor(prisma: PrismaService, config: ConfigService<AppEnv, true>) {
    super(prisma, config);
  }
}
