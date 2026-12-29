import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

@Injectable()
export class SplShippingProvider extends BaseCarrierShippingAdapter {
  readonly metadata: CarrierMetadata = {
    key: 'spl',
    nameAr: 'سبل - البريد السعودي (SPL)',
    nameEn: 'SPL (Saudi Post)',
    trackingPrefix: 'SPL',
    requiredEnvKeys: ['SPL_API_KEY', 'SPL_ACCOUNT_NUMBER'],
  };

  constructor(prisma: PrismaService, config: ConfigService<AppEnv, true>) {
    super(prisma, config);
  }
}
