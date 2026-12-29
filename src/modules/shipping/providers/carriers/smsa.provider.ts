import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

@Injectable()
export class SmsaShippingProvider extends BaseCarrierShippingAdapter {
  readonly metadata: CarrierMetadata = {
    key: 'smsa',
    nameAr: 'سمسا إكسبرس (SMSA)',
    nameEn: 'SMSA Express',
    trackingPrefix: 'SMSA',
    requiredEnvKeys: ['SMSA_API_KEY', 'SMSA_PASSKEY'],
  };

  constructor(prisma: PrismaService, config: ConfigService<AppEnv, true>) {
    super(prisma, config);
  }
}
