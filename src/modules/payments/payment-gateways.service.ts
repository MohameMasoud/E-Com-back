import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';

export type PaymentGatewayMode = 'test' | 'live';

export interface StoredPaymentGatewayConfig {
  key: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  type: 'card' | 'bnpl' | 'wallet' | 'offline';
  enabled: boolean;
  isDefault: boolean;
  mode: PaymentGatewayMode;
  feeFixed: number;
  feePercent: number;
  supportsRefund: boolean;
}

export interface PublicPaymentGateway {
  key: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  type: 'card' | 'bnpl' | 'wallet' | 'offline';
  enabled: boolean;
  isDefault: boolean;
  mode: PaymentGatewayMode;
  feeFixed: number;
  feePercent: number;
  supportsRefund: boolean;
}

export interface AdminPaymentGateway extends PublicPaymentGateway {
  configuredOnBackend: boolean;
}

interface GatewayDefinition extends StoredPaymentGatewayConfig {
  requiredEnvKeys: Array<keyof AppEnv>;
}

const SETTING_KEY = 'payment_gateways';

const DEFAULT_GATEWAY_DEFINITIONS: GatewayDefinition[] = [
  {
    key: 'moyasar',
    nameAr: 'ميسر (مدى / فيزا / ماستركارد / Apple Pay)',
    nameEn: 'Moyasar (Mada / Visa / Mastercard / Apple Pay)',
    descriptionAr: 'بوابة دفع إلكترونية معتمدة في المملكة العربية السعودية',
    descriptionEn: 'Saudi-licensed payment gateway supporting Mada, cards, and Apple Pay',
    type: 'card',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['MOYASAR_SECRET_KEY', 'MOYASAR_WEBHOOK_SECRET'],
  },
  {
    key: 'tap',
    nameAr: 'تاب بايمنتس (Tap Payments)',
    nameEn: 'Tap Payments',
    descriptionAr: 'دفع إلكتروني سريع عبر مدى والبطاقات الائتمانية',
    descriptionEn: 'Fast online payments via Mada and credit cards',
    type: 'card',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['TAP_SECRET_KEY'],
  },
  {
    key: 'hyperpay',
    nameAr: 'هايبر باي (HyperPay)',
    nameEn: 'HyperPay',
    descriptionAr: 'بوابة دفع متكاملة لمدى وفيزا وماستركارد',
    descriptionEn: 'Comprehensive gateway for Mada, Visa, and Mastercard',
    type: 'card',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['HYPERPAY_ACCESS_TOKEN', 'HYPERPAY_ENTITY_ID'],
  },
  {
    key: 'tabby',
    nameAr: 'تابي (قسّمها على 4 دفعات)',
    nameEn: 'Tabby (Split in 4)',
    descriptionAr: 'اشترِ الآن وادفع لاحقاً بدون فوائد',
    descriptionEn: 'Buy now, pay later in 4 interest-free installments',
    type: 'bnpl',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['TABBY_SECRET_KEY'],
  },
  {
    key: 'tamara',
    nameAr: 'تمارا (قسّمها على 4 دفعات)',
    nameEn: 'Tamara (Split in 4)',
    descriptionAr: 'دفع مرن بدون رسوم تأخير',
    descriptionEn: 'Flexible interest-free installment payments',
    type: 'bnpl',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['TAMARA_API_TOKEN'],
  },
  {
    key: 'stcpay',
    nameAr: 'STC Pay',
    nameEn: 'STC Pay',
    descriptionAr: 'الدفع الفوري عبر محفظة STC Pay',
    descriptionEn: 'Instant payment via STC Pay wallet',
    type: 'wallet',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: ['STCPAY_MERCHANT_ID', 'STCPAY_SECRET_KEY'],
  },
  {
    key: 'cod',
    nameAr: 'الدفع عند الاستلام',
    nameEn: 'Cash on Delivery',
    descriptionAr: 'ادفع نقداً أو بالبطاقة عند استلام طلبك',
    descriptionEn: 'Pay by cash or card upon delivery',
    type: 'offline',
    enabled: true,
    isDefault: true,
    mode: 'live',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: false,
    requiredEnvKeys: [],
  },
  {
    key: 'bank_transfer',
    nameAr: 'تحويل بنكي',
    nameEn: 'Bank Transfer',
    descriptionAr: 'تحويل مباشر للحساب البنكي للمتجر',
    descriptionEn: 'Direct transfer to the store bank account',
    type: 'offline',
    enabled: false,
    isDefault: false,
    mode: 'live',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: false,
    requiredEnvKeys: [],
  },
];

@Injectable()
export class PaymentGatewaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  private isConfiguredOnBackend(def: GatewayDefinition): boolean {
    if (def.requiredEnvKeys.length === 0) return true;
    return def.requiredEnvKeys.every((envKey) => {
      const val = this.config.get(envKey, { infer: true });
      return typeof val === 'string' && val.trim().length > 0;
    });
  }

  private async loadStoredConfigs(): Promise<Map<string, Partial<StoredPaymentGatewayConfig>>> {
    const map = new Map<string, Partial<StoredPaymentGatewayConfig>>();
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: SETTING_KEY },
      select: { value: true },
    });

    if (setting && Array.isArray(setting.value)) {
      for (const entry of setting.value) {
        if (entry && typeof entry === 'object' && 'key' in entry) {
          const item = entry as Record<string, unknown>;
          const key = typeof item.key === 'string' ? item.key.trim().toLowerCase() : '';
          if (key) {
            map.set(key, {
              key,
              nameAr: typeof item.nameAr === 'string' ? item.nameAr : undefined,
              nameEn: typeof item.nameEn === 'string' ? item.nameEn : undefined,
              descriptionAr: typeof item.descriptionAr === 'string' ? item.descriptionAr : undefined,
              descriptionEn: typeof item.descriptionEn === 'string' ? item.descriptionEn : undefined,
              enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
              isDefault: typeof item.isDefault === 'boolean' ? item.isDefault : undefined,
              mode: item.mode === 'live' ? 'live' : item.mode === 'test' ? 'test' : undefined,
              feeFixed:
                typeof item.feeFixed === 'number' && Number.isFinite(item.feeFixed)
                  ? Math.max(0, item.feeFixed)
                  : undefined,
              feePercent:
                typeof item.feePercent === 'number' && Number.isFinite(item.feePercent)
                  ? Math.min(100, Math.max(0, item.feePercent))
                  : undefined,
            });
          }
        }
      }
    }

    return map;
  }

  async listAdmin(): Promise<AdminPaymentGateway[]> {
    const storedMap = await this.loadStoredConfigs();

    return DEFAULT_GATEWAY_DEFINITIONS.map((def) => {
      const saved = storedMap.get(def.key);
      return {
        key: def.key,
        nameAr: saved?.nameAr ?? def.nameAr,
        nameEn: saved?.nameEn ?? def.nameEn,
        descriptionAr: saved?.descriptionAr ?? def.descriptionAr,
        descriptionEn: saved?.descriptionEn ?? def.descriptionEn,
        type: def.type,
        enabled: saved?.enabled ?? def.enabled,
        isDefault: saved?.isDefault ?? def.isDefault,
        mode: saved?.mode ?? def.mode,
        feeFixed: saved?.feeFixed ?? def.feeFixed,
        feePercent: saved?.feePercent ?? def.feePercent,
        supportsRefund: def.supportsRefund,
        configuredOnBackend: this.isConfiguredOnBackend(def),
      };
    });
  }

  async listPublic(): Promise<PublicPaymentGateway[]> {
    const all = await this.listAdmin();
    return all
      .filter((gateway) => gateway.enabled)
      .map(({ configuredOnBackend: _omit, ...publicGateway }) => publicGateway);
  }

  async updateGateways(
    gatewaysInput: Array<{
      key: string;
      enabled: boolean;
      isDefault?: boolean;
      mode?: PaymentGatewayMode;
      feeFixed?: number;
      feePercent?: number;
      nameAr?: string;
      nameEn?: string;
      descriptionAr?: string;
      descriptionEn?: string;
    }>,
  ): Promise<AdminPaymentGateway[]> {
    const allowedKeys = new Set(DEFAULT_GATEWAY_DEFINITIONS.map((d) => d.key));
    const currentList = await this.listAdmin();
    const nextByKey = new Map(currentList.map((g) => [g.key, g]));

    for (const item of gatewaysInput) {
      const key = item.key.trim().toLowerCase();
      if (!allowedKeys.has(key)) {
        throw new BadRequestException(`Unknown payment gateway key "${item.key}"`);
      }

      const existing = nextByKey.get(key)!;
      nextByKey.set(key, {
        ...existing,
        enabled: item.enabled,
        isDefault: item.isDefault ?? existing.isDefault,
        mode: item.mode ?? existing.mode,
        feeFixed: item.feeFixed !== undefined ? Math.max(0, Number(item.feeFixed)) : existing.feeFixed,
        feePercent:
          item.feePercent !== undefined
            ? Math.min(100, Math.max(0, Number(item.feePercent)))
            : existing.feePercent,
        nameAr: item.nameAr?.trim() || existing.nameAr,
        nameEn: item.nameEn?.trim() || existing.nameEn,
        descriptionAr: item.descriptionAr?.trim() ?? existing.descriptionAr,
        descriptionEn: item.descriptionEn?.trim() ?? existing.descriptionEn,
      });
    }

    const merged = DEFAULT_GATEWAY_DEFINITIONS.map((def) => nextByKey.get(def.key)!);

    // Ensure at most one enabled gateway is marked default
    let defaultAssigned = false;
    for (const g of merged) {
      if (!g.enabled) {
        g.isDefault = false;
      } else if (g.isDefault && !defaultAssigned) {
        defaultAssigned = true;
      } else {
        g.isDefault = false;
      }
    }
    if (!defaultAssigned) {
      const firstEnabled = merged.find((g) => g.enabled);
      if (firstEnabled) firstEnabled.isDefault = true;
    }

    // Never store configuredOnBackend or secret keys in database
    const sanitizedToStore: StoredPaymentGatewayConfig[] = merged.map(
      ({ configuredOnBackend: _omit, ...rest }) => rest,
    );

    await this.prisma.storeSetting.upsert({
      where: { key: SETTING_KEY },
      update: {
        value: sanitizedToStore as unknown as Prisma.InputJsonValue,
        isPublic: false,
        description: 'Merchant payment gateway settings (non-secret)',
      },
      create: {
        key: SETTING_KEY,
        value: sanitizedToStore as unknown as Prisma.InputJsonValue,
        isPublic: false,
        description: 'Merchant payment gateway settings (non-secret)',
      },
    });

    return this.listAdmin();
  }
}
