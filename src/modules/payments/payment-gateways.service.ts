import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import {
  CryptoVaultService,
  type EncryptedEnvelopeInput,
  type ValidationStatus,
} from '../security/crypto-vault.service';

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
  bankDetails?: {
    bankNameAr?: string;
    bankNameEn?: string;
    accountHolder?: string;
    iban?: string;
    accountNumber?: string;
    instructionsAr?: string;
    instructionsEn?: string;
  };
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
  maskedKeyHints: Record<string, string>;
  validationStatus: ValidationStatus;
  validationMessage: string | null;
  validatedAt: string | null;
}

interface GatewayDefinition extends StoredPaymentGatewayConfig {
  requiredEnvKeys: Array<keyof AppEnv>;
}

const SETTING_KEY = 'payment_gateways';

const DEFAULT_GATEWAY_DEFINITIONS: GatewayDefinition[] = [
  {
    key: 'xpay',
    nameAr: 'XPay',
    nameEn: 'XPay Egypt',
    descriptionAr: 'دفع إلكتروني مخصص للطلبات داخل مصر بالجنيه المصري',
    descriptionEn: 'Hosted checkout for Egypt orders in Egyptian pounds',
    type: 'card',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: false,
    requiredEnvKeys: ['XPAY_SECRET_KEY', 'XPAY_WEBHOOK_SECRET'],
  },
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
    key: 'apple_pay',
    nameAr: 'Apple Pay',
    nameEn: 'Apple Pay',
    descriptionAr: 'دفع سريع وآمن عبر Apple Pay',
    descriptionEn: 'Fast and secure checkout with Apple Pay',
    type: 'wallet',
    enabled: false,
    isDefault: false,
    mode: 'test',
    feeFixed: 0,
    feePercent: 0,
    supportsRefund: true,
    requiredEnvKeys: [],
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
    descriptionAr: 'تحويل مباشر للحساب البنكي للمتجر مع رفع إيصال التحويل',
    descriptionEn: 'Direct transfer to the store bank account with receipt upload',
    type: 'offline',
    enabled: true,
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
    private readonly vault: CryptoVaultService,
  ) {}

  private normalizeKey(keyRaw: string): string {
    const key = keyRaw.trim().toLowerCase();
    return key === 'stc_pay' ? 'stcpay' : key;
  }

  private getDefinition(keyRaw: string): GatewayDefinition {
    const key = this.normalizeKey(keyRaw);
    const def = DEFAULT_GATEWAY_DEFINITIONS.find((d) => d.key === key);
    if (!def) {
      throw new NotFoundException(`Unknown payment gateway key "${keyRaw}"`);
    }
    return def;
  }

  private getEnvCredentials(def: GatewayDefinition): Record<string, string> {
    const creds: Record<string, string> = {};
    for (const envKey of def.requiredEnvKeys) {
      const val = this.config.get(envKey, { infer: true });
      if (typeof val === 'string' && val.trim().length > 0) {
        creds[envKey] = val.trim();
      }
    }
    return creds;
  }

  private hasRequiredEnvKeys(def: GatewayDefinition): boolean {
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
              bankDetails:
                item.bankDetails && typeof item.bankDetails === 'object'
                  ? (item.bankDetails as StoredPaymentGatewayConfig['bankDetails'])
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

    return Promise.all(
      DEFAULT_GATEWAY_DEFINITIONS.map(async (def) => {
        const saved = storedMap.get(def.key);
        const vaultMeta = await this.vault.getVaultMeta('payment', def.key);
        const envCreds = this.getEnvCredentials(def);
        const envConfigured = this.hasRequiredEnvKeys(def);
        const configuredOnBackend = def.type === 'offline' || vaultMeta.hasStoredVault || envConfigured;
        const maskedKeyHints =
          Object.keys(vaultMeta.maskedKeyHints).length > 0
            ? vaultMeta.maskedKeyHints
            : this.vault.maskCredentialsMap(envCreds);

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
          ...(saved?.bankDetails ? { bankDetails: saved.bankDetails } : {}),
          configuredOnBackend,
          maskedKeyHints,
          validationStatus: def.type === 'offline' ? 'VALID' : vaultMeta.validationStatus,
          validationMessage: def.type === 'offline' ? null : vaultMeta.validationMessage,
          validatedAt: def.type === 'offline' ? null : vaultMeta.validatedAt,
        };
      }),
    );
  }

  async listActiveCountries() {
    const countries = await this.prisma.country.findMany({
      where: { isActive: true },
      select: {
        code: true,
        nameAr: true,
        nameEn: true,
        currencyCode: true,
        enabledPaymentProviders: true,
      },
      orderBy: { nameEn: 'asc' },
    });

    return countries.map((country) => ({
      ...country,
      enabledPaymentProviders: Array.isArray(country.enabledPaymentProviders)
        ? country.enabledPaymentProviders
            .filter((key): key is string => typeof key === 'string')
            .map((key) => this.normalizeKey(key))
        : [],
    }));
  }

  async updateCountryProviders(countryCodeRaw: string, providerKeys: string[]) {
    const countryCode = countryCodeRaw.trim().toUpperCase();
    const country = await this.prisma.country.findUnique({
      where: { code: countryCode },
      select: { code: true, isActive: true },
    });
    if (!country?.isActive) {
      throw new BadRequestException(`Country "${countryCode}" is not active`);
    }

    const allowedKeys = new Set<string>();
    for (const rawKey of providerKeys) {
      const key = this.normalizeKey(rawKey);
      const definition = DEFAULT_GATEWAY_DEFINITIONS.find((item) => item.key === key);
      if (!definition) {
        throw new BadRequestException(`Unknown payment gateway key "${rawKey}"`);
      }
      if (key === 'xpay' && countryCode !== 'EG') {
        throw new BadRequestException('XPay is only available for Egypt');
      }
      if (countryCode === 'EG' && key !== 'xpay' && definition.type !== 'offline') {
        throw new BadRequestException(`Payment gateway "${key}" is not available for Egypt`);
      }
      allowedKeys.add(key);
    }

    const enabledPaymentProviders = [...allowedKeys];
    await this.prisma.country.update({
      where: { code: countryCode },
      data: { enabledPaymentProviders: enabledPaymentProviders as Prisma.InputJsonValue },
    });

    return { code: countryCode, enabledPaymentProviders };
  }

  /**
   * Public storefront endpoint:
   * Returns enabled offline methods and configured online gateways (both live and test mode include mode flag so storefront displays a clear badge).
   */
  async listPublic(countryCode = 'SA'): Promise<PublicPaymentGateway[]> {
    const country = await this.prisma.country.findUnique({
      where: { code: countryCode.toUpperCase() },
      select: { isActive: true, enabledPaymentProviders: true },
    });
    if (!country?.isActive) {
      throw new BadRequestException(`Country "${countryCode}" is not active`);
    }
    const allowedKeys = new Set(
      Array.isArray(country.enabledPaymentProviders)
        ? (country.enabledPaymentProviders as string[]).map((key) => key.toLowerCase())
        : [],
    );
    const all = await this.listAdmin();
    return all
      .filter((gateway) => {
        if (!gateway.enabled) return false;
        if (!allowedKeys.has(gateway.key.toLowerCase())) return false;
        if (gateway.key === 'xpay' && countryCode.toUpperCase() !== 'EG') return false;
        if (gateway.key !== 'xpay' && countryCode.toUpperCase() === 'EG' && gateway.type !== 'offline') {
          return false;
        }
        if (gateway.type === 'offline') return true;
        return (
          gateway.configuredOnBackend &&
          (gateway.mode === 'live' || gateway.mode === 'test') &&
          gateway.validationStatus !== 'INVALID'
        );
      })
      .map(
        ({
          configuredOnBackend: _c,
          maskedKeyHints: _m,
          validationStatus: _vs,
          validationMessage: _vm,
          validatedAt: _va,
          ...publicGateway
        }) => publicGateway,
      );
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
      bankDetails?: StoredPaymentGatewayConfig['bankDetails'];
    }>,
  ): Promise<AdminPaymentGateway[]> {
    const allowedKeys = new Set(DEFAULT_GATEWAY_DEFINITIONS.map((d) => d.key));
    const currentList = await this.listAdmin();
    const nextByKey = new Map(currentList.map((g) => [g.key, g]));

    for (const item of gatewaysInput) {
      const key = this.normalizeKey(item.key);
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
        ...(item.bankDetails !== undefined ? { bankDetails: item.bankDetails } : {}),
      });
    }

    const merged = DEFAULT_GATEWAY_DEFINITIONS.map((def) => nextByKey.get(def.key)!);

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

    const sanitizedToStore: StoredPaymentGatewayConfig[] = merged.map(
      ({
        configuredOnBackend: _c,
        maskedKeyHints: _m,
        validationStatus: _vs,
        validationMessage: _vm,
        validatedAt: _va,
        ...rest
      }) => rest,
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

  async saveGatewayCredentials(
    keyRaw: string,
    encryptedEnvelope: EncryptedEnvelopeInput | string,
    mode?: PaymentGatewayMode,
  ) {
    const def = this.getDefinition(keyRaw);
    if (def.type === 'offline') {
      throw new BadRequestException(`Gateway "${def.key}" does not use API credentials`);
    }

    const credentials = this.vault.decryptEnvelope(encryptedEnvelope);
    const meta = await this.vault.saveEncryptedCredentials('payment', def.key, credentials);

    if (mode) {
      const current = await this.listAdmin();
      const target = current.find((g) => g.key === def.key);
      if (target) {
        await this.updateGateways([{ key: def.key, enabled: target.enabled, mode }]);
      }
    }

    return {
      key: def.key,
      configuredOnBackend: true,
      maskedKeyHints: meta.maskedKeyHints,
      validationStatus: meta.validationStatus,
      validationMessage: meta.validationMessage,
      validatedAt: meta.validatedAt,
    };
  }

  async validateGatewayCredentials(keyRaw: string) {
    const def = this.getDefinition(keyRaw);
    const currentList = await this.listAdmin();
    const gateway = currentList.find((g) => g.key === def.key)!;

    if (def.type === 'offline') {
      return {
        key: def.key,
        configuredOnBackend: true,
        maskedKeyHints: {},
        validationStatus: 'VALID' as ValidationStatus,
        validationMessage: 'Offline payment method does not require API keys',
        validatedAt: new Date().toISOString(),
        mode: gateway.mode,
      };
    }

    const storedCreds = await this.vault.getDecryptedCredentials('payment', def.key);
    const creds = storedCreds ?? this.getEnvCredentials(def);
    const maskedKeyHints = this.vault.maskCredentialsMap(creds);

    if (Object.keys(creds).length === 0) {
      const meta = await this.vault.setValidationMeta('payment', def.key, {
        validationStatus: 'INVALID',
        validationMessage: 'No credentials configured in encrypted vault or .env',
        maskedKeyHints: {},
      });
      return { key: def.key, configuredOnBackend: false, mode: gateway.mode, ...meta };
    }

    const findCred = (...candidates: string[]): string => {
      for (const c of candidates) {
        if (creds[c]) return creds[c];
        const lower = Object.keys(creds).find((k) => k.toLowerCase() === c.toLowerCase());
        if (lower && creds[lower]) return creds[lower];
      }
      return '';
    };

    let status: ValidationStatus = 'VALID';
    let message = `Credentials format verified for ${gateway.mode} mode`;

    const secretKey = findCred('secretKey', 'MOYASAR_SECRET_KEY', 'TAP_SECRET_KEY', 'TABBY_SECRET_KEY', 'STCPAY_SECRET_KEY');
    const apiToken = findCred('apiToken', 'accessToken', 'TAMARA_API_TOKEN', 'HYPERPAY_ACCESS_TOKEN');
    const primarySecret = secretKey || apiToken;

    if (!primarySecret) {
      status = 'INVALID';
      message = 'Primary secret key / API token is missing';
    } else if (def.key === 'moyasar') {
      if (gateway.mode === 'live' && !primarySecret.startsWith('sk_live_')) {
        status = 'INVALID';
        message = 'Moyasar live mode requires a key starting with sk_live_';
      } else if (gateway.mode === 'test' && !primarySecret.startsWith('sk_test_')) {
        status = 'INVALID';
        message = 'Moyasar test mode requires a key starting with sk_test_';
      } else {
        try {
          const auth = Buffer.from(`${primarySecret}:`).toString('base64');
          const res = await fetch('https://api.moyasar.com/v1/payments?per=1', {
            method: 'GET',
            headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(6000),
          });
          if (res.status === 401 || res.status === 403) {
            status = 'INVALID';
            message = 'Moyasar rejected the provided secret key';
          } else if (res.ok) {
            status = 'VALID';
            message = `Moyasar ${gateway.mode} credentials verified live with provider`;
          } else {
            status = gateway.mode === 'test' ? 'VALID' : 'UNVERIFIED';
            message =
              gateway.mode === 'test'
                ? 'Moyasar test key format verified (sandbox ready for testing)'
                : `Moyasar returned HTTP ${res.status} during verification check`;
          }
        } catch {
          status = gateway.mode === 'test' ? 'VALID' : 'UNVERIFIED';
          message =
            gateway.mode === 'test'
              ? 'Moyasar test key format verified offline (sandbox ready for testing)'
              : 'Format matches mode, but outbound verification to Moyasar could not complete';
        }
      }
    } else if (def.key === 'tap') {
      if (gateway.mode === 'live' && !primarySecret.startsWith('sk_live_')) {
        status = 'INVALID';
        message = 'Tap live mode requires a key starting with sk_live_';
      } else if (gateway.mode === 'test' && !primarySecret.startsWith('sk_test_')) {
        status = 'INVALID';
        message = 'Tap test mode requires a key starting with sk_test_';
      } else {
        try {
          const res = await fetch('https://api.tap.company/v2/charges/?limit=1', {
            method: 'GET',
            headers: { Authorization: `Bearer ${primarySecret}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(6000),
          });
          if (res.status === 401 || res.status === 403) {
            status = 'INVALID';
            message = 'Tap rejected the provided secret key';
          } else if (res.ok) {
            status = 'VALID';
            message = `Tap ${gateway.mode} credentials verified live with provider`;
          } else {
            status = gateway.mode === 'test' ? 'VALID' : 'UNVERIFIED';
            message =
              gateway.mode === 'test'
                ? 'Tap test key format verified (sandbox ready for testing)'
                : `Tap returned HTTP ${res.status} during verification check`;
          }
        } catch {
          status = gateway.mode === 'test' ? 'VALID' : 'UNVERIFIED';
          message =
            gateway.mode === 'test'
              ? 'Tap test key format verified offline (sandbox ready for testing)'
              : 'Format matches mode, but outbound verification to Tap could not complete';
        }
      }
    } else if (def.key === 'tabby') {
      if (gateway.mode === 'live' && primarySecret.startsWith('sk_test_')) {
        status = 'INVALID';
        message = 'Tabby test key cannot be used in live mode';
      } else if (gateway.mode === 'test' && primarySecret.startsWith('sk_live_')) {
        status = 'INVALID';
        message = 'Tabby live key cannot be used in test mode';
      }
    }

    const meta = await this.vault.setValidationMeta('payment', def.key, {
      validationStatus: status,
      validationMessage: message,
      maskedKeyHints,
    });

    return {
      key: def.key,
      configuredOnBackend: true,
      mode: gateway.mode,
      ...meta,
    };
  }
}
