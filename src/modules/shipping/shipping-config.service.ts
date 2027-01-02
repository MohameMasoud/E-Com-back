import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  CryptoVaultService,
  type EncryptedEnvelopeInput,
  type ValidationStatus,
} from '../security/crypto-vault.service';
import { AramexShippingProvider } from './providers/carriers/aramex.provider';
import { DhlShippingProvider } from './providers/carriers/dhl.provider';
import { RedboxShippingProvider } from './providers/carriers/redbox.provider';
import { SmsaShippingProvider } from './providers/carriers/smsa.provider';
import { SplShippingProvider } from './providers/carriers/spl.provider';
import type { BaseCarrierShippingAdapter } from './providers/carriers/base-carrier.provider';

export type ShippingPlatformMode = 'manual' | 'carrier' | 'hybrid';
export type CarrierMode = 'test' | 'live';
export type AramexProductGroupMode = 'AUTO' | 'DOM' | 'EXP';

export interface AramexSenderSettings {
  name: string;
  company: string;
  phone: string;
  phone2: string;
  email: string;
  countryCode: string;
  state: string;
  city: string;
  line1: string;
  line2: string;
  postcode: string;
  pickupLocation: string;
}

export interface AramexPackageSettings {
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  weightKg: number;
  descriptionOfGoods: string;
  productGroup: AramexProductGroupMode;
  productType: string;
}

export interface AramexAutomationSettings {
  autoCreateOnPaid: boolean;
  autoCreateOnConfirm: boolean;
  autoCreateOnCod: boolean;
  useLiveRates: boolean;
}

export interface AramexSettings {
  sender: AramexSenderSettings;
  package: AramexPackageSettings;
  automation: AramexAutomationSettings;
}

export interface AramexSettingsUpdateInput {
  sender?: Partial<AramexSenderSettings>;
  package?: Partial<AramexPackageSettings>;
  automation?: Partial<AramexAutomationSettings>;
}

export interface ManualShippingConfig {
  enabled: boolean;
  labelAr: string;
  labelEn: string;
  flatRate: number;
  freeShippingThreshold: number | null;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  notes?: string;
}

export interface StoredCarrierConfig {
  key: 'aramex' | 'smsa' | 'dhl' | 'spl' | 'redbox';
  nameAr: string;
  nameEn: string;
  enabled: boolean;
  isDefault: boolean;
  mode: CarrierMode;
  flatRate: number;
  freeShippingThreshold: number | null;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
}

export interface AdminCarrierConfig extends StoredCarrierConfig {
  configuredOnBackend: boolean;
  maskedKeyHints: Record<string, string>;
  validationStatus: ValidationStatus;
  validationMessage: string | null;
  validatedAt: string | null;
}

export interface ShippingConfigPublic {
  mode: ShippingPlatformMode;
  manual: ManualShippingConfig;
  carriers: StoredCarrierConfig[];
}

export interface ShippingConfigAdmin {
  mode: ShippingPlatformMode;
  manual: ManualShippingConfig;
  carriers: AdminCarrierConfig[];
  aramexSettings: AramexSettings;
}

const SETTING_KEY = 'shipping_config';

function getSettingKey(countryCode: string): string {
  const code = countryCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new BadRequestException('Invalid shipping country code');
  return code === 'SA' ? SETTING_KEY : `${SETTING_KEY}_${code}`;
}

const DEFAULT_MANUAL_CONFIG: ManualShippingConfig = {
  enabled: true,
  labelAr: 'شحن قياسي (مندوب المتجر)',
  labelEn: 'Standard Manual Shipping',
  flatRate: 25,
  freeShippingThreshold: 300,
  estimatedDaysMin: 2,
  estimatedDaysMax: 5,
  notes: '',
};

const DEFAULT_CARRIERS: StoredCarrierConfig[] = [
  {
    key: 'aramex',
    nameAr: 'أرامكس (Aramex)',
    nameEn: 'Aramex',
    enabled: false,
    isDefault: false,
    mode: 'test',
    flatRate: 28,
    freeShippingThreshold: 350,
    estimatedDaysMin: 2,
    estimatedDaysMax: 4,
  },
];

export function defaultAramexSettings(countryCode = 'SA'): AramexSettings {
  const normalizedCountry = countryCode.trim().toUpperCase() || 'SA';
  return {
    sender: {
      name: '',
      company: '',
      phone: '',
      phone2: '',
      email: '',
      countryCode: normalizedCountry,
      state: '',
      city: '',
      line1: '',
      line2: '',
      postcode: '',
      pickupLocation: '',
    },
    package: {
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      weightKg: 1,
      descriptionOfGoods: 'Online store order',
      productGroup: 'AUTO',
      productType: '',
    },
    automation: {
      autoCreateOnPaid: true,
      autoCreateOnConfirm: true,
      autoCreateOnCod: true,
      useLiveRates: false,
    },
  };
}

function normalizeNonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

function normalizeString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function mergeAramexSettings(
  base: AramexSettings,
  patch?: AramexSettingsUpdateInput | Partial<Record<string, unknown>> | null,
): AramexSettings {
  const raw = (patch ?? {}) as AramexSettingsUpdateInput;
  const senderPatch = (raw.sender ?? {}) as Partial<AramexSenderSettings>;
  const pkgPatch = (raw.package ?? {}) as Partial<AramexPackageSettings>;
  const autoPatch = (raw.automation ?? {}) as Partial<AramexAutomationSettings>;

  const rawProductGroup =
    typeof pkgPatch.productGroup === 'string' ? pkgPatch.productGroup.trim().toUpperCase() : undefined;
  const productGroup: AramexProductGroupMode =
    rawProductGroup === 'DOM' || rawProductGroup === 'EXP' || rawProductGroup === 'AUTO'
      ? rawProductGroup
      : base.package.productGroup;

  const senderCountryRaw = normalizeString(senderPatch.countryCode, base.sender.countryCode).toUpperCase();
  const senderCountryCode = /^[A-Z]{2}$/.test(senderCountryRaw)
    ? senderCountryRaw
    : base.sender.countryCode;

  return {
    sender: {
      name: normalizeString(senderPatch.name, base.sender.name),
      company: normalizeString(senderPatch.company, base.sender.company),
      phone: normalizeString(senderPatch.phone, base.sender.phone),
      phone2: normalizeString(senderPatch.phone2, base.sender.phone2),
      email: normalizeString(senderPatch.email, base.sender.email),
      countryCode: senderCountryCode,
      state: normalizeString(senderPatch.state, base.sender.state),
      city: normalizeString(senderPatch.city, base.sender.city),
      line1: normalizeString(senderPatch.line1, base.sender.line1),
      line2: normalizeString(senderPatch.line2, base.sender.line2),
      postcode: normalizeString(senderPatch.postcode, base.sender.postcode),
      pickupLocation: normalizeString(senderPatch.pickupLocation, base.sender.pickupLocation),
    },
    package: {
      lengthCm: normalizeNonNegativeNumber(pkgPatch.lengthCm, base.package.lengthCm),
      widthCm: normalizeNonNegativeNumber(pkgPatch.widthCm, base.package.widthCm),
      heightCm: normalizeNonNegativeNumber(pkgPatch.heightCm, base.package.heightCm),
      weightKg: normalizeNonNegativeNumber(pkgPatch.weightKg, base.package.weightKg),
      descriptionOfGoods:
        normalizeString(pkgPatch.descriptionOfGoods, base.package.descriptionOfGoods) ||
        base.package.descriptionOfGoods,
      productGroup,
      productType: normalizeString(pkgPatch.productType, base.package.productType).toUpperCase(),
    },
    automation: {
      autoCreateOnPaid:
        typeof autoPatch.autoCreateOnPaid === 'boolean'
          ? autoPatch.autoCreateOnPaid
          : base.automation.autoCreateOnPaid,
      autoCreateOnConfirm:
        typeof autoPatch.autoCreateOnConfirm === 'boolean'
          ? autoPatch.autoCreateOnConfirm
          : base.automation.autoCreateOnConfirm,
      autoCreateOnCod:
        typeof autoPatch.autoCreateOnCod === 'boolean'
          ? autoPatch.autoCreateOnCod
          : base.automation.autoCreateOnCod,
      useLiveRates:
        typeof autoPatch.useLiveRates === 'boolean'
          ? autoPatch.useLiveRates
          : base.automation.useLiveRates,
    },
  };
}

@Injectable()
export class ShippingConfigService {
  private readonly carrierAdapters: Map<string, BaseCarrierShippingAdapter>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: CryptoVaultService,
    aramex: AramexShippingProvider,
    smsa?: SmsaShippingProvider,
    dhl?: DhlShippingProvider,
    spl?: SplShippingProvider,
    redbox?: RedboxShippingProvider,
  ) {
    this.carrierAdapters = new Map<string, BaseCarrierShippingAdapter>([
      [aramex.providerKey, aramex],
      ...(smsa ? [[smsa.providerKey, smsa] as [string, BaseCarrierShippingAdapter]] : []),
      ...(dhl ? [[dhl.providerKey, dhl] as [string, BaseCarrierShippingAdapter]] : []),
      ...(spl ? [[spl.providerKey, spl] as [string, BaseCarrierShippingAdapter]] : []),
      ...(redbox ? [[redbox.providerKey, redbox] as [string, BaseCarrierShippingAdapter]] : []),
    ]);
  }

  private getAdapterOrThrow(keyRaw: string): BaseCarrierShippingAdapter {
    const key = keyRaw.trim().toLowerCase();
    const adapter = this.carrierAdapters.get(key);
    if (!adapter) {
      throw new NotFoundException(`Unknown shipping carrier key "${keyRaw}"`);
    }
    return adapter;
  }

  private async readRaw(countryCode = 'SA'): Promise<{
    mode: ShippingPlatformMode;
    manual: ManualShippingConfig;
    carriers: StoredCarrierConfig[];
    aramexSettings: AramexSettings;
  }> {
    const normalizedCountry = countryCode.trim().toUpperCase();
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: getSettingKey(normalizedCountry) },
      select: { value: true },
    });

    const raw = (setting?.value ?? {}) as {
      mode?: unknown;
      manual?: Partial<ManualShippingConfig>;
      carriers?: Array<Partial<StoredCarrierConfig>>;
      aramexSettings?: AramexSettingsUpdateInput;
    };

    const mode: ShippingPlatformMode =
      raw.mode === 'carrier' || raw.mode === 'hybrid' || raw.mode === 'manual'
        ? raw.mode
        : normalizedCountry === 'EG' && !setting
          ? 'carrier'
          : 'manual';

    const manual: ManualShippingConfig = {
      enabled:
        raw.manual?.enabled ??
        (normalizedCountry === 'EG' && !setting ? false : DEFAULT_MANUAL_CONFIG.enabled),
      labelAr:
        raw.manual?.labelAr?.trim() ||
        (normalizedCountry === 'EG' ? 'شحن قياسي داخل مصر' : DEFAULT_MANUAL_CONFIG.labelAr),
      labelEn:
        raw.manual?.labelEn?.trim() ||
        (normalizedCountry === 'EG' ? 'Standard Egypt Shipping' : DEFAULT_MANUAL_CONFIG.labelEn),
      flatRate:
        typeof raw.manual?.flatRate === 'number' && Number.isFinite(raw.manual.flatRate)
          ? Math.max(0, raw.manual.flatRate)
          : normalizedCountry === 'EG' && !setting
            ? 0
            : DEFAULT_MANUAL_CONFIG.flatRate,
      freeShippingThreshold:
        raw.manual?.freeShippingThreshold === null
          ? null
          : typeof raw.manual?.freeShippingThreshold === 'number' &&
              Number.isFinite(raw.manual.freeShippingThreshold)
            ? Math.max(0, raw.manual.freeShippingThreshold)
            : normalizedCountry === 'EG' && !setting
              ? null
              : DEFAULT_MANUAL_CONFIG.freeShippingThreshold,
      estimatedDaysMin:
        typeof raw.manual?.estimatedDaysMin === 'number'
          ? Math.max(0, Math.floor(raw.manual.estimatedDaysMin))
          : DEFAULT_MANUAL_CONFIG.estimatedDaysMin,
      estimatedDaysMax:
        typeof raw.manual?.estimatedDaysMax === 'number'
          ? Math.max(0, Math.floor(raw.manual.estimatedDaysMax))
          : DEFAULT_MANUAL_CONFIG.estimatedDaysMax,
      notes: typeof raw.manual?.notes === 'string' ? raw.manual.notes : '',
    };

    const rawByKey = new Map<string, Partial<StoredCarrierConfig>>();
    if (Array.isArray(raw.carriers)) {
      for (const c of raw.carriers) {
        if (c && typeof c.key === 'string') {
          rawByKey.set(c.key.trim().toLowerCase(), c);
        }
      }
    }

    const carriers: StoredCarrierConfig[] = DEFAULT_CARRIERS.map((def) => {
      const saved = rawByKey.get(def.key);
      return {
        key: def.key,
        nameAr: saved?.nameAr?.trim() || def.nameAr,
        nameEn: saved?.nameEn?.trim() || def.nameEn,
        enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : def.enabled,
        isDefault: typeof saved?.isDefault === 'boolean' ? saved.isDefault : def.isDefault,
        mode: saved?.mode === 'live' ? 'live' : saved?.mode === 'test' ? 'test' : def.mode,
        flatRate:
          typeof saved?.flatRate === 'number' && Number.isFinite(saved.flatRate)
            ? Math.max(0, saved.flatRate)
            : normalizedCountry === 'EG' && !setting
              ? 0
              : def.flatRate,
        freeShippingThreshold:
          saved?.freeShippingThreshold === null
            ? null
            : typeof saved?.freeShippingThreshold === 'number' &&
                Number.isFinite(saved.freeShippingThreshold)
              ? Math.max(0, saved.freeShippingThreshold)
              : normalizedCountry === 'EG' && !setting
                ? null
                : def.freeShippingThreshold,
        estimatedDaysMin:
          typeof saved?.estimatedDaysMin === 'number'
            ? Math.max(0, Math.floor(saved.estimatedDaysMin))
            : def.estimatedDaysMin,
        estimatedDaysMax:
          typeof saved?.estimatedDaysMax === 'number'
            ? Math.max(0, Math.floor(saved.estimatedDaysMax))
            : def.estimatedDaysMax,
      };
    });

    const aramexSettings = mergeAramexSettings(
      defaultAramexSettings(normalizedCountry),
      raw.aramexSettings,
    );

    return { mode, manual, carriers, aramexSettings };
  }

  async getAramexSettings(countryCode = 'SA'): Promise<AramexSettings> {
    const raw = await this.readRaw(countryCode);
    return raw.aramexSettings;
  }

  async updateAramexSettings(
    input: AramexSettingsUpdateInput,
    countryCode = 'SA',
  ): Promise<AramexSettings> {
    const updated = await this.updateConfig({ aramexSettings: input }, countryCode);
    return updated.aramexSettings;
  }

  async getAdminConfig(countryCode = 'SA'): Promise<ShippingConfigAdmin> {
    const raw = await this.readRaw(countryCode);
    const carriers = await Promise.all(
      raw.carriers.map(async (carrier) => {
        const adapter = this.carrierAdapters.get(carrier.key);
        const vaultMeta = await this.vault.getVaultMeta('shipping', carrier.key);
        const envConfigured = adapter?.isConfiguredOnBackend() ?? false;
        const configuredOnBackend = vaultMeta.hasStoredVault || envConfigured;

        return {
          ...carrier,
          configuredOnBackend,
          maskedKeyHints: vaultMeta.maskedKeyHints,
          validationStatus: vaultMeta.validationStatus,
          validationMessage: vaultMeta.validationMessage,
          validatedAt: vaultMeta.validatedAt,
        };
      }),
    );

    return {
      mode: raw.mode,
      manual: raw.manual,
      carriers,
      aramexSettings: raw.aramexSettings,
    };
  }

  async listActiveCountries() {
    return this.prisma.country.findMany({
      where: { isActive: true },
      select: { code: true, nameAr: true, nameEn: true, currencyCode: true },
      orderBy: { nameEn: 'asc' },
    });
  }

  /**
   * Public storefront endpoint:
   * Returns enabled configured carriers (without any sender contact info or credentials).
   */
  async getPublicConfig(countryCode = 'SA'): Promise<ShippingConfigPublic> {
    const normalizedCountryCode = countryCode.trim().toUpperCase();
    const country = await this.prisma.country.findUnique({
      where: { code: normalizedCountryCode },
      select: { isActive: true, enabledShippingProviders: true },
    });
    if (!country?.isActive) {
      throw new BadRequestException(`Country "${normalizedCountryCode}" is not active`);
    }
    const enabledProviders = new Set(
      Array.isArray(country.enabledShippingProviders)
        ? (country.enabledShippingProviders as string[]).map((key) => key.toLowerCase())
        : [],
    );

    const admin = await this.getAdminConfig(countryCode);
    const carriers =
      admin.mode === 'manual'
        ? []
        : admin.carriers
            .filter(
              (c) =>
                c.enabled &&
                enabledProviders.has(c.key.toLowerCase()) &&
                c.configuredOnBackend &&
                (c.mode === 'live' || c.mode === 'test') &&
                c.validationStatus !== 'INVALID',
            )
            .map(
              ({
                configuredOnBackend: _c,
                maskedKeyHints: _m,
                validationStatus: _vs,
                validationMessage: _vm,
                validatedAt: _va,
                ...pub
              }) => pub,
            );

    // When no carrier is enabled/configured, keep store courier ("مندوب المتجر") available as default fallback.
    const manualFallbackActive =
      carriers.length === 0 &&
      enabledProviders.has('manual') &&
      (normalizedCountryCode === 'SA' || admin.manual.enabled);
    const manual = {
      ...admin.manual,
      enabled:
        manualFallbackActive ||
        (enabledProviders.has('manual') && admin.manual.enabled),
    };

    return {
      mode: manualFallbackActive && admin.mode === 'carrier' ? 'manual' : admin.mode,
      manual,
      carriers,
    };
  }

  async updateConfig(input: {
    mode?: ShippingPlatformMode;
    manual?: Partial<ManualShippingConfig>;
    carriers?: Array<{
      key: string;
      enabled?: boolean;
      isDefault?: boolean;
      mode?: CarrierMode;
      flatRate?: number;
      freeShippingThreshold?: number | null;
      estimatedDaysMin?: number;
      estimatedDaysMax?: number;
      nameAr?: string;
      nameEn?: string;
    }>;
    aramexSettings?: AramexSettingsUpdateInput;
  }, countryCode = 'SA'): Promise<ShippingConfigAdmin> {
    const normalizedCountryCode = countryCode.trim().toUpperCase();
    const country = await this.prisma.country.findUnique({
      where: { code: normalizedCountryCode },
      select: { code: true, isActive: true },
    });
    if (!country?.isActive) {
      throw new BadRequestException(`Country "${normalizedCountryCode}" is not active`);
    }

    const settingKey = getSettingKey(normalizedCountryCode);
    const current = await this.readRaw(normalizedCountryCode);
    const allowedKeys = new Set<string>(DEFAULT_CARRIERS.map((c) => c.key));

    const nextMode: ShippingPlatformMode = input.mode ?? current.mode;
    const nextManual: ManualShippingConfig = {
      ...current.manual,
      ...(input.manual ?? {}),
      flatRate:
        input.manual?.flatRate !== undefined
          ? Math.max(0, Number(input.manual.flatRate))
          : current.manual.flatRate,
      freeShippingThreshold:
        input.manual?.freeShippingThreshold === null
          ? null
          : input.manual?.freeShippingThreshold !== undefined
            ? Math.max(0, Number(input.manual.freeShippingThreshold))
            : current.manual.freeShippingThreshold,
    };

    const nextByKey = new Map(current.carriers.map((c) => [c.key, c]));
    if (Array.isArray(input.carriers)) {
      for (const item of input.carriers) {
        const key = item.key.trim().toLowerCase();
        if (!allowedKeys.has(key)) {
          throw new BadRequestException(`Unknown shipping carrier key "${item.key}"`);
        }
        const existing = nextByKey.get(key as StoredCarrierConfig['key'])!;
        nextByKey.set(existing.key, {
          ...existing,
          nameAr: item.nameAr?.trim() || existing.nameAr,
          nameEn: item.nameEn?.trim() || existing.nameEn,
          enabled: item.enabled ?? existing.enabled,
          isDefault: item.isDefault ?? existing.isDefault,
          mode: item.mode ?? existing.mode,
          flatRate:
            item.flatRate !== undefined ? Math.max(0, Number(item.flatRate)) : existing.flatRate,
          freeShippingThreshold:
            item.freeShippingThreshold === null
              ? null
              : item.freeShippingThreshold !== undefined
                ? Math.max(0, Number(item.freeShippingThreshold))
                : existing.freeShippingThreshold,
          estimatedDaysMin:
            item.estimatedDaysMin !== undefined
              ? Math.max(0, Math.floor(item.estimatedDaysMin))
              : existing.estimatedDaysMin,
          estimatedDaysMax:
            item.estimatedDaysMax !== undefined
              ? Math.max(0, Math.floor(item.estimatedDaysMax))
              : existing.estimatedDaysMax,
        });
      }
    }

    const nextCarriers = DEFAULT_CARRIERS.map((d) => nextByKey.get(d.key)!);

    let defaultAssigned = false;
    for (const c of nextCarriers) {
      if (!c.enabled) {
        c.isDefault = false;
      } else if (c.isDefault && !defaultAssigned) {
        defaultAssigned = true;
      } else {
        c.isDefault = false;
      }
    }
    if (!defaultAssigned) {
      const firstEnabled = nextCarriers.find((c) => c.enabled);
      if (firstEnabled) firstEnabled.isDefault = true;
    }

    const nextAramexSettings = input.aramexSettings
      ? mergeAramexSettings(current.aramexSettings, input.aramexSettings)
      : current.aramexSettings;

    const enabledCarriers = nextMode === 'manual' ? [] : nextCarriers.filter((carrier) => carrier.enabled);
    const enabledShippingProviders: string[] = enabledCarriers.map((carrier) => carrier.key);
    if (
      nextMode === 'manual' ||
      nextManual.enabled ||
      (normalizedCountryCode === 'SA' && enabledCarriers.length === 0)
    ) {
      enabledShippingProviders.push('manual');
    }

    const valuePayload = {
      mode: nextMode,
      manual: nextManual,
      carriers: nextCarriers,
      aramexSettings: nextAramexSettings,
    } as unknown as Prisma.InputJsonValue;

    await this.prisma.$transaction([
      this.prisma.storeSetting.upsert({
        where: { key: settingKey },
        update: {
          value: valuePayload,
          isPublic: false,
          description: 'Shipping mode, manual settings, Aramex sender/automation settings, and carrier configuration (non-secret)',
        },
        create: {
          key: settingKey,
          value: valuePayload,
          isPublic: false,
          description: 'Shipping mode, manual settings, Aramex sender/automation settings, and carrier configuration (non-secret)',
        },
      }),
      this.prisma.country.update({
        where: { code: normalizedCountryCode },
        data: {
          enabledShippingProviders: enabledShippingProviders as Prisma.InputJsonValue,
        },
      }),
    ]);

    return this.getAdminConfig(normalizedCountryCode);
  }

  async saveCarrierCredentials(
    keyRaw: string,
    encryptedEnvelope: EncryptedEnvelopeInput | string,
    mode?: CarrierMode,
    countryCode = 'SA',
  ) {
    const adapter = this.getAdapterOrThrow(keyRaw);
    const credentials = this.vault.decryptEnvelope(encryptedEnvelope);
    const meta = await this.vault.saveEncryptedCredentials('shipping', adapter.providerKey, credentials);

    if (mode) {
      await this.updateConfig(
        {
          carriers: [{ key: adapter.providerKey, mode }],
        },
        countryCode,
      );
    }

    return {
      key: adapter.providerKey,
      configuredOnBackend: true,
      maskedKeyHints: meta.maskedKeyHints,
      validationStatus: meta.validationStatus,
      validationMessage: meta.validationMessage,
      validatedAt: meta.validatedAt,
    };
  }

  async validateCarrierCredentials(keyRaw: string, countryCode = 'SA') {
    const adapter = this.getAdapterOrThrow(keyRaw);
    const normalizedCountry = countryCode.trim().toUpperCase() || 'SA';
    const admin = await this.getAdminConfig(normalizedCountry);
    const carrier = admin.carriers.find((c) => c.key === adapter.providerKey)!;
    const stored = await this.vault.getDecryptedCredentials('shipping', adapter.providerKey);
    const envConfigured = adapter.isConfiguredOnBackend();
    const maskedKeyHints = stored ? this.vault.maskCredentialsMap(stored) : carrier.maskedKeyHints;

    if (typeof adapter.validateConnection === 'function') {
      const check = await adapter.validateConnection(normalizedCountry);
      const meta = await this.vault.setValidationMeta('shipping', adapter.providerKey, {
        validationStatus: check.ok ? 'VALID' : 'INVALID',
        validationMessage: check.message,
        maskedKeyHints,
      });
      return {
        key: adapter.providerKey,
        configuredOnBackend: Boolean(stored || envConfigured),
        mode: carrier.mode,
        missingFields: check.missingFields ?? [],
        ...meta,
      };
    }

    if (!stored && !envConfigured) {
      const meta = await this.vault.setValidationMeta('shipping', adapter.providerKey, {
        validationStatus: 'INVALID',
        validationMessage: 'No credentials configured in encrypted vault or environment',
        maskedKeyHints: {},
      });
      return {
        key: adapter.providerKey,
        configuredOnBackend: false,
        mode: carrier.mode,
        ...meta,
      };
    }

    const requiredKeys = adapter.metadata.requiredEnvKeys;
    const minFields =
      carrier.mode === 'test' ? 1 : Math.min(2, requiredKeys.length);
    const hasEnoughVaultFields =
      stored && Object.values(stored).filter((v) => String(v ?? '').trim().length > 0).length >= minFields;

    if (!envConfigured && !hasEnoughVaultFields) {
      const meta = await this.vault.setValidationMeta('shipping', adapter.providerKey, {
        validationStatus: 'INVALID',
        validationMessage: `Missing required credentials for ${adapter.metadata.nameEn}`,
        maskedKeyHints,
      });
      return {
        key: adapter.providerKey,
        configuredOnBackend: true,
        mode: carrier.mode,
        ...meta,
      };
    }

    const meta = await this.vault.setValidationMeta('shipping', adapter.providerKey, {
      validationStatus: 'VALID',
      validationMessage:
        carrier.mode === 'test'
          ? `${adapter.metadata.nameEn} test/sandbox credentials verified and ready for testing`
          : `${adapter.metadata.nameEn} credentials verified for live mode`,
      maskedKeyHints,
    });

    return {
      key: adapter.providerKey,
      configuredOnBackend: true,
      mode: carrier.mode,
      ...meta,
    };
  }
}
