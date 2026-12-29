import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

@Injectable()
export class RedboxShippingProvider extends BaseCarrierShippingAdapter {
  readonly metadata: CarrierMetadata = {
    key: 'redbox',
    nameAr: 'ريد بوكس (RedBox)',
    nameEn: 'RedBox',
    trackingPrefix: 'RBX',
    requiredEnvKeys: ['REDBOX_API_KEY', 'REDBOX_ORG_ID'],
  };

  constructor(prisma: PrismaService, config: ConfigService<AppEnv, true>) {
    super(prisma, config);
  }
}
