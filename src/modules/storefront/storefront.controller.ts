import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';

const STOREFRONT_CONFIG_KEY = 'storefront_config';

const DEFAULT_STOREFRONT_CONFIG = {
  brandNameAr: 'دار عطار',
  brandNameEn: 'Dar Attar',
  accentColor: '#0F5132',
  announcementBar: {
    enabled: true,
    textAr: 'شحن مجاني للطلبات فوق 300 ريال داخل المملكة',
    textEn: 'Free shipping on orders over 300 SAR across Saudi Arabia',
    href: '/products',
    bgColor: '#0F5132',
  },
  heroSlides: [],
  widePromoBanner: {
    enabled: true,
    kickerAr: 'إصدار محدود',
    kickerEn: 'Limited Edition',
    titleAr: 'مجموعات الهدايا الفاخرة',
    titleEn: 'Luxury Gift Collections',
    subtitleAr: 'تغليف ملكي مجاني مع كل طلب',
    subtitleEn: 'Complimentary royal packaging with every order',
    ctaAr: 'تسوّق الآن',
    ctaEn: 'Shop Now',
    href: '/products?category=gifting',
  },
  featureBanners: [],
  sections: {
    showCategories: true,
    showFeaturedProducts: true,
    showOfferBanners: true,
    showTrustBar: true,
  },
};

@ApiTags('Storefront')
@Controller()
export class StorefrontController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('storefront/config')
  @ApiOperation({ summary: 'Get public storefront CMS configuration' })
  async getConfig() {
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: STOREFRONT_CONFIG_KEY },
      select: { value: true },
    });

    const data =
      setting?.value && typeof setting.value === 'object' && !Array.isArray(setting.value)
        ? setting.value
        : DEFAULT_STOREFRONT_CONFIG;

    return { success: true, data };
  }

  @Put('admin/storefront/config')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  @ApiOperation({ summary: 'Update storefront CMS configuration (Admin)' })
  async updateConfig(@Body() payload: Record<string, unknown>) {
    const safeValue =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload
        : DEFAULT_STOREFRONT_CONFIG;

    const saved = await this.prisma.storeSetting.upsert({
      where: { key: STOREFRONT_CONFIG_KEY },
      update: {
        value: safeValue as Prisma.InputJsonValue,
        isPublic: true,
        description: 'Storefront CMS configuration (brand, hero slides, banners, sections)',
      },
      create: {
        key: STOREFRONT_CONFIG_KEY,
        value: safeValue as Prisma.InputJsonValue,
        isPublic: true,
        description: 'Storefront CMS configuration (brand, hero slides, banners, sections)',
      },
      select: { value: true },
    });

    return { success: true, data: saved.value };
  }
}
