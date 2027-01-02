import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShippingStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { createClientAsync, type Client } from 'soap';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { CryptoVaultService } from '../../../security/crypto-vault.service';
import type {
  CarrierValidationResult,
  CreateShipmentInput,
  ShipmentResult,
  ShippingRateOption,
  ShippingRateQuery,
  TrackingResult,
} from '../../contracts/shipping-provider.interface';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';

export type AramexProductGroupMode = 'AUTO' | 'DOM' | 'EXP';

export interface AramexResolvedConfig {
  mode: 'test' | 'live';
  carrierEnabled: boolean;
  flatRate: number;
  freeShippingThreshold: number | null;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  api: {
    username: string;
    password: string;
    accountNumber: string;
    accountPin: string;
    accountEntity: string;
    accountCountryCode: string;
    shippingUrl: string;
    ratesUrl: string;
    trackingUrl: string;
    locationUrl: string;
  };
  sender: {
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
  };
  package: {
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    weightKg: number;
    descriptionOfGoods: string;
    productGroup: AramexProductGroupMode;
    productType: string;
  };
  automation: {
    autoCreateOnPaid: boolean;
    autoCreateOnConfirm: boolean;
    autoCreateOnCod: boolean;
    useLiveRates: boolean;
  };
}

interface RawShippingSetting {
  carriers?: Array<{
    key?: string;
    enabled?: boolean;
    mode?: string;
    flatRate?: number;
    freeShippingThreshold?: number | null;
    estimatedDaysMin?: number;
    estimatedDaysMax?: number;
  }>;
  aramexSettings?: {
    sender?: Partial<AramexResolvedConfig['sender']>;
    package?: Partial<AramexResolvedConfig['package']>;
    automation?: Partial<AramexResolvedConfig['automation']>;
  };
}

const DEFAULT_SHIPPING_URL = 'https://ws.aramex.net/shippingapi/shipping/service_1_0.svc';
const DEFAULT_RATES_URL = 'https://ws.aramex.net/shippingapi/ratecalculator/service_1_0.svc';
const DEFAULT_TRACKING_URL = 'https://ws.aramex.net/shippingapi/tracking/service_1_0.svc';
const DEFAULT_LOCATION_URL = 'https://ws.aramex.net/ShippingAPI/Location/Service_1_0.svc';
const SOAP_TIMEOUT_MS = 12_000;

function extractSoapNotificationMessage(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const notifications = (result as { Notifications?: { Notification?: unknown } }).Notifications;
  const notification = notifications?.Notification;
  if (Array.isArray(notification)) {
    return notification
      .map((item) =>
        item && typeof item === 'object' && typeof (item as { Message?: unknown }).Message === 'string'
          ? (item as { Message: string }).Message.trim()
          : '',
      )
      .filter(Boolean)
      .join('; ');
  }
  if (notification && typeof notification === 'object') {
    const message = (notification as { Message?: unknown }).Message;
    return typeof message === 'string' ? message.trim() : '';
  }
  return '';
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

@Injectable()
export class AramexShippingProvider extends BaseCarrierShippingAdapter {
  private readonly logger = new Logger(AramexShippingProvider.name);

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
      'ARAMEX_ACCOUNT_COUNTRY_CODE',
      'ARAMEX_ORIGIN_LINE1',
      'ARAMEX_ORIGIN_CITY',
      'ARAMEX_ORIGIN_POSTCODE',
    ],
  };

  constructor(
    prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
    private readonly vault: CryptoVaultService,
  ) {
    super(prisma, config);
  }

  private env(key: keyof AppEnv): string {
    const value = this.config.get(key, { infer: true });
    return typeof value === 'string' ? value.trim() : '';
  }

  private async runtimeCredentials(): Promise<Record<string, string>> {
    return (await this.vault.getDecryptedCredentials('shipping', 'aramex')) ?? {};
  }

  private credential(
    runtime: Record<string, string>,
    field: string,
    envKey: keyof AppEnv,
  ): string {
    return runtime[field]?.trim() || this.env(envKey);
  }

  private str(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private positiveNum(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return fallback;
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new ServiceUnavailableException(`Aramex request timed out during ${label}`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async invokeSoap(
    promise: Promise<unknown>,
    label: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    const result = await this.withTimeout(promise, SOAP_TIMEOUT_MS, label);
    return Array.isArray(result) ? result[0] : result;
  }

  private async createSoapClient(serviceUrl: string): Promise<Client> {
    const cleanUrl = serviceUrl.trim();
    const wsdlUrl = `${cleanUrl}?wsdl`;
    const client = await this.withTimeout(
      createClientAsync(wsdlUrl, { wsdl_options: { timeout: SOAP_TIMEOUT_MS } }),
      SOAP_TIMEOUT_MS,
      'WSDL fetch',
    );
    client.setEndpoint(cleanUrl);
    return client;
  }

  private transaction(ref1 = '', ref2 = '') {
    return {
      Reference1: ref1,
      Reference2: ref2,
      Reference3: '',
      Reference4: '',
      Reference5: '',
    };
  }

  private clientInfoFromConfig(cfg: AramexResolvedConfig) {
    return {
      UserName: cfg.api.username,
      Password: cfg.api.password,
      Version: 'v1',
      AccountNumber: cfg.api.accountNumber,
      AccountPin: cfg.api.accountPin,
      AccountEntity: cfg.api.accountEntity,
      AccountCountryCode: cfg.api.accountCountryCode || 'SA',
    };
  }

  async resolveRuntimeConfig(countryCode = 'SA'): Promise<AramexResolvedConfig> {
    const normalizedCountry = countryCode.trim().toUpperCase() || 'SA';
    const settingKey =
      normalizedCountry === 'SA' ? 'shipping_config' : `shipping_config_${normalizedCountry}`;

    const [setting, runtime] = await Promise.all([
      this.prisma.storeSetting.findUnique({
        where: { key: settingKey },
        select: { value: true },
      }),
      this.runtimeCredentials(),
    ]);

    const raw = (setting?.value ?? {}) as RawShippingSetting;
    const carrierCfg = raw.carriers?.find((c) => c.key?.toLowerCase() === 'aramex');
    const savedSender = raw.aramexSettings?.sender ?? {};
    const savedPkg = raw.aramexSettings?.package ?? {};
    const savedAuto = raw.aramexSettings?.automation ?? {};

    const envAutoCreateRaw = this.env('ARAMEX_AUTO_CREATE_SHIPMENT').toLowerCase();
    const envAutoCreate = envAutoCreateRaw !== 'false';

    const accountCountryCode =
      this.credential(runtime, 'accountCountryCode', 'ARAMEX_ACCOUNT_COUNTRY_CODE').toUpperCase() ||
      normalizedCountry;

    const rawProductGroup =
      this.str(savedPkg.productGroup).toUpperCase() ||
      this.credential(runtime, 'productGroup', 'ARAMEX_PRODUCT_GROUP').toUpperCase() ||
      'AUTO';
    const productGroup: AramexProductGroupMode =
      rawProductGroup === 'DOM' || rawProductGroup === 'EXP' || rawProductGroup === 'AUTO'
        ? rawProductGroup
        : 'AUTO';

    const senderCountryCode =
      this.str(savedSender.countryCode).toUpperCase() ||
      this.credential(runtime, 'originCountryCode', 'ARAMEX_ORIGIN_COUNTRY_CODE').toUpperCase() ||
      accountCountryCode;

    return {
      mode: carrierCfg?.mode === 'live' ? 'live' : 'test',
      carrierEnabled: Boolean(carrierCfg?.enabled),
      flatRate:
        typeof carrierCfg?.flatRate === 'number' && Number.isFinite(carrierCfg.flatRate)
          ? Math.max(0, carrierCfg.flatRate)
          : 28,
      freeShippingThreshold:
        carrierCfg?.freeShippingThreshold === null
          ? null
          : typeof carrierCfg?.freeShippingThreshold === 'number' &&
              Number.isFinite(carrierCfg.freeShippingThreshold)
            ? Math.max(0, carrierCfg.freeShippingThreshold)
            : 350,
      estimatedDaysMin:
        typeof carrierCfg?.estimatedDaysMin === 'number' && carrierCfg.estimatedDaysMin >= 0
          ? Math.floor(carrierCfg.estimatedDaysMin)
          : 2,
      estimatedDaysMax:
        typeof carrierCfg?.estimatedDaysMax === 'number' && carrierCfg.estimatedDaysMax >= 0
          ? Math.floor(carrierCfg.estimatedDaysMax)
          : 4,
      api: {
        username: this.credential(runtime, 'username', 'ARAMEX_USERNAME'),
        password: this.credential(runtime, 'password', 'ARAMEX_PASSWORD'),
        accountNumber: this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER'),
        accountPin: this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN'),
        accountEntity: this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY'),
        accountCountryCode,
        shippingUrl:
          this.credential(runtime, 'shippingUrl', 'ARAMEX_SHIPPING_URL') || DEFAULT_SHIPPING_URL,
        ratesUrl: this.credential(runtime, 'ratesUrl', 'ARAMEX_RATES_URL') || DEFAULT_RATES_URL,
        trackingUrl:
          this.credential(runtime, 'trackingUrl', 'ARAMEX_TRACKING_URL') || DEFAULT_TRACKING_URL,
        locationUrl:
          this.credential(runtime, 'locationUrl', 'ARAMEX_LOCATION_URL') || DEFAULT_LOCATION_URL,
      },
      sender: {
        name:
          this.str(savedSender.name) ||
          this.credential(runtime, 'originContactName', 'ARAMEX_ORIGIN_CONTACT_NAME'),
        company:
          this.str(savedSender.company) ||
          this.credential(runtime, 'originCompany', 'ARAMEX_ORIGIN_COMPANY'),
        phone:
          this.str(savedSender.phone) ||
          this.credential(runtime, 'originPhone', 'ARAMEX_ORIGIN_PHONE'),
        phone2: this.str(savedSender.phone2) || this.str(runtime.originPhone2),
        email:
          this.str(savedSender.email) ||
          this.credential(runtime, 'originEmail', 'ARAMEX_ORIGIN_EMAIL'),
        countryCode: senderCountryCode,
        state:
          this.str(savedSender.state) ||
          this.credential(runtime, 'originState', 'ARAMEX_ORIGIN_STATE'),
        city:
          this.str(savedSender.city) ||
          this.credential(runtime, 'originCity', 'ARAMEX_ORIGIN_CITY'),
        line1:
          this.str(savedSender.line1) ||
          this.credential(runtime, 'originLine1', 'ARAMEX_ORIGIN_LINE1'),
        line2:
          this.str(savedSender.line2) ||
          this.credential(runtime, 'originLine2', 'ARAMEX_ORIGIN_LINE2'),
        postcode:
          this.str(savedSender.postcode) ||
          this.credential(runtime, 'originPostcode', 'ARAMEX_ORIGIN_POSTCODE'),
        pickupLocation:
          this.str(savedSender.pickupLocation) ||
          this.credential(runtime, 'pickupLocation', 'ARAMEX_PICKUP_LOCATION'),
      },
      package: {
        lengthCm: this.positiveNum(
          savedPkg.lengthCm ?? this.credential(runtime, 'packageLength', 'ARAMEX_PACKAGE_LENGTH'),
          20,
        ),
        widthCm: this.positiveNum(
          savedPkg.widthCm ?? this.credential(runtime, 'packageWidth', 'ARAMEX_PACKAGE_WIDTH'),
          20,
        ),
        heightCm: this.positiveNum(
          savedPkg.heightCm ?? this.credential(runtime, 'packageHeight', 'ARAMEX_PACKAGE_HEIGHT'),
          20,
        ),
        weightKg: this.positiveNum(
          savedPkg.weightKg ?? this.credential(runtime, 'packageWeightKg', 'ARAMEX_PACKAGE_WEIGHT_KG'),
          1,
        ),
        descriptionOfGoods:
          this.str(savedPkg.descriptionOfGoods) || 'Online store order',
        productGroup,
        productType:
          this.str(savedPkg.productType).toUpperCase() ||
          this.credential(runtime, 'productType', 'ARAMEX_PRODUCT_TYPE').toUpperCase(),
      },
      automation: {
        autoCreateOnPaid:
          typeof savedAuto.autoCreateOnPaid === 'boolean'
            ? savedAuto.autoCreateOnPaid
            : envAutoCreate,
        autoCreateOnConfirm:
          typeof savedAuto.autoCreateOnConfirm === 'boolean'
            ? savedAuto.autoCreateOnConfirm
            : envAutoCreate,
        autoCreateOnCod:
          typeof savedAuto.autoCreateOnCod === 'boolean'
            ? savedAuto.autoCreateOnCod
            : envAutoCreate,
        useLiveRates:
          typeof savedAuto.useLiveRates === 'boolean' ? savedAuto.useLiveRates : false,
      },
    };
  }

  getMissingApiFields(cfg: AramexResolvedConfig): string[] {
    const missing: string[] = [];
    if (!cfg.api.username) missing.push('username');
    if (!cfg.api.password) missing.push('password');
    if (!cfg.api.accountNumber) missing.push('accountNumber');
    if (!cfg.api.accountPin) missing.push('accountPin');
    if (!cfg.api.accountEntity) missing.push('accountEntity');
    if (!cfg.api.accountCountryCode) missing.push('accountCountryCode');
    return missing;
  }

  getMissingSenderFields(cfg: AramexResolvedConfig): string[] {
    const missing: string[] = [];
    if (!cfg.sender.name) missing.push('sender.name');
    if (!cfg.sender.phone) missing.push('sender.phone');
    if (!cfg.sender.city) missing.push('sender.city');
    if (!cfg.sender.line1) missing.push('sender.line1');
    if (!cfg.sender.countryCode) missing.push('sender.countryCode');
    return missing;
  }

  resolveProductSelection(
    cfg: AramexResolvedConfig,
    destinationCountryCode: string,
  ): { productGroup: 'DOM' | 'EXP'; productType: string } {
    const originCountry = (cfg.sender.countryCode || cfg.api.accountCountryCode || 'SA').toUpperCase();
    const destCountry = destinationCountryCode.trim().toUpperCase();

    if (cfg.package.productGroup === 'DOM') {
      return { productGroup: 'DOM', productType: cfg.package.productType || 'ONP' };
    }
    if (cfg.package.productGroup === 'EXP') {
      return { productGroup: 'EXP', productType: cfg.package.productType || 'PDX' };
    }

    const isDomestic = originCountry === destCountry;
    return {
      productGroup: isDomestic ? 'DOM' : 'EXP',
      productType: cfg.package.productType || (isDomestic ? 'ONP' : 'PDX'),
    };
  }

  buildShipperPayload(cfg: AramexResolvedConfig) {
    return {
      Reference1: cfg.sender.company || cfg.sender.name || 'Store',
      Reference2: '',
      AccountNumber: cfg.api.accountNumber,
      PartyAddress: {
        Line1: cfg.sender.line1,
        Line2: cfg.sender.line2,
        Line3: '',
        City: cfg.sender.city,
        StateOrProvinceCode: cfg.sender.state,
        PostCode: cfg.sender.postcode,
        CountryCode: cfg.sender.countryCode || cfg.api.accountCountryCode || 'SA',
      },
      Contact: {
        PersonName: cfg.sender.name,
        CompanyName: cfg.sender.company || cfg.sender.name,
        PhoneNumber1: cfg.sender.phone,
        PhoneNumber2: cfg.sender.phone2,
        EmailAddress: cfg.sender.email,
        Type: 'P',
      },
    };
  }

  buildConsigneePayload(order: {
    countryCode: string;
    guestPhone?: string | null;
    guestEmail?: string | null;
    shippingAddressSnap?: unknown;
    customer?: {
      firstName?: string | null;
      lastName?: string | null;
      phone?: string | null;
      email?: string | null;
    } | null;
  }): {
    consignee: {
      Reference1: string;
      Reference2: string;
      AccountNumber: string;
      PartyAddress: {
        Line1: string;
        Line2: string;
        Line3: string;
        City: string;
        StateOrProvinceCode: string;
        PostCode: string;
        CountryCode: string;
      };
      Contact: {
        PersonName: string;
        PhoneNumber1: string;
        PhoneNumber2: string;
        EmailAddress: string;
        Type: string;
      };
    };
    missingFields: string[];
  } {
    const snap =
      order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
        ? (order.shippingAddressSnap as Record<string, unknown>)
        : {};

    const customerFullName = [order.customer?.firstName, order.customer?.lastName]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(' ')
      .trim();

    const personName =
      this.str(snap.recipient) || this.str(snap.customerName) || customerFullName;
    const phone =
      this.str(snap.phone) || this.str(order.guestPhone) || this.str(order.customer?.phone);
    const email =
      this.str(snap.email) || this.str(order.guestEmail) || this.str(order.customer?.email);
    const city = this.str(snap.city);
    const line1 = this.str(snap.address) || this.str(snap.street);
    const line2 = this.str(snap.district) || this.str(snap.line2);
    const state = this.str(snap.region) || this.str(snap.state);
    const postcode = this.str(snap.postalCode) || this.str(snap.postcode);
    const countryCode = (this.str(snap.countryCode) || order.countryCode || 'SA').toUpperCase();

    const missingFields: string[] = [];
    if (!personName) missingFields.push('recipient.name');
    if (!phone) missingFields.push('recipient.phone');
    if (!city) missingFields.push('recipient.city');
    if (!line1) missingFields.push('recipient.address');
    if (!countryCode) missingFields.push('recipient.countryCode');

    return {
      consignee: {
        Reference1: '',
        Reference2: '',
        AccountNumber: '',
        PartyAddress: {
          Line1: line1,
          Line2: line2,
          Line3: '',
          City: city,
          StateOrProvinceCode: state,
          PostCode: postcode,
          CountryCode: countryCode,
        },
        Contact: {
          PersonName: personName,
          PhoneNumber1: phone,
          PhoneNumber2: '',
          EmailAddress: email,
          Type: 'P',
        },
      },
      missingFields,
    };
  }

  private calculatePackageMetrics(
    items: Array<{ quantity: number; product?: { weightGrams?: number | null } | null }>,
    cfg: AramexResolvedConfig,
  ): { weightKg: number; numberOfPieces: number } {
    const totalGrams = items.reduce((sum, item) => {
      const grams = Number(item.product?.weightGrams ?? 0);
      const qty = Math.max(0, Number(item.quantity ?? 0));
      return sum + (Number.isFinite(grams) && grams > 0 ? grams * qty : 0);
    }, 0);

    const totalQty = items.reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.quantity ?? 0))), 0);
    const weightKg =
      totalGrams > 0
        ? Math.max(0.1, Number((totalGrams / 1000).toFixed(2)))
        : Math.max(0.1, Number((cfg.package.weightKg || 1).toFixed(2)));

    return {
      weightKg,
      numberOfPieces: Math.max(1, totalQty),
    };
  }

  private mapTrackingStatus(updateCode?: string): ShippingStatus {
    const code = (updateCode ?? '').trim().toUpperCase();
    if (/DELIVER|POD|SIGNED/.test(code)) return 'DELIVERED';
    if (/OUT.*DELIVER|WITH.*COURIER|ASSIGN/.test(code)) return 'OUT_FOR_DELIVERY';
    if (/FAILED|UNDELIVER|EXCEPT|PROBLEM/.test(code)) return 'DELIVERY_FAILED';
    if (/RETURN|RTO|RTS/.test(code)) return 'RETURNED';
    if (/TRANSIT|FLIGHT|HUB|WAY|DEPART|ARRIV/.test(code)) return 'IN_TRANSIT';
    if (/SHIP|PICK|COLLECT|CARRIER|WAREHOUSE/.test(code)) return 'SHIPPED';
    if (/READY|LABEL|MANIFEST|AWAIT/.test(code)) return 'READY_FOR_SHIPMENT';
    return 'IN_TRANSIT';
  }

  override async validateConnection(countryCode = 'SA'): Promise<CarrierValidationResult> {
    const cfg = await this.resolveRuntimeConfig(countryCode);
    const missingApi = this.getMissingApiFields(cfg);
    const missingSender = this.getMissingSenderFields(cfg);
    const missingFields = [...missingApi, ...missingSender];

    if (missingApi.length > 0) {
      return {
        ok: false,
        message: `بيانات الربط مع أرامكس غير مكتملة: ${missingApi.join(', ')}`,
        missingFields,
      };
    }

    if (missingSender.length > 0) {
      return {
        ok: false,
        message: `بيانات المرسل في إعدادات أرامكس غير مكتملة: ${missingSender.join(', ')}`,
        missingFields,
      };
    }

    try {
      const client = await this.createSoapClient(cfg.api.locationUrl);
      const response = await this.invokeSoap(
        client.FetchCitiesAsync({
          ClientInfo: this.clientInfoFromConfig(cfg),
          Transaction: this.transaction('HEALTHCHECK'),
          CountryCode: cfg.sender.countryCode || cfg.api.accountCountryCode || 'SA',
          State: cfg.sender.state,
          NameStartsWith: '',
        }),
        'FetchCities validation',
      );
      const result = response?.FetchCitiesResult ?? response;
      if (result?.HasErrors) {
        const msg = extractSoapNotificationMessage(result) || 'Aramex rejected credentials check';
        return { ok: false, message: msg, missingFields: [] };
      }
      return {
        ok: true,
        message:
          cfg.mode === 'test'
            ? 'تم التحقق من بيانات أرامكس والاتصال بنجاح (وضع الاختبار)'
            : 'تم التحقق من بيانات أرامكس وبيانات المرسل والاتصال المباشر بنجاح',
        missingFields: [],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Aramex API';
      return { ok: false, message: msg, missingFields: [] };
    }
  }

  async fetchCities(countryCode: string, state = '', nameStartsWith = '') {
    const cfg = await this.resolveRuntimeConfig(countryCode);
    const missingApi = this.getMissingApiFields(cfg);
    if (missingApi.length > 0) {
      throw new ServiceUnavailableException(
        `Aramex location credentials are not configured (${missingApi.join(', ')})`,
      );
    }
    const client = await this.createSoapClient(cfg.api.locationUrl);
    const response = await this.invokeSoap(
      client.FetchCitiesAsync({
        ClientInfo: this.clientInfoFromConfig(cfg),
        Transaction: this.transaction(),
        CountryCode: countryCode.toUpperCase(),
        State: state,
        NameStartsWith: nameStartsWith,
      }),
      'FetchCities',
    );
    return {
      hasErrors: Boolean(response?.FetchCitiesResult?.HasErrors),
      notifications: response?.FetchCitiesResult?.Notifications ?? [],
      cities: response?.FetchCitiesResult?.Cities?.string ?? [],
    };
  }

  async validateAddress(input: {
    countryCode: string;
    city: string;
    line1: string;
    line2?: string;
    postcode?: string;
  }) {
    const cfg = await this.resolveRuntimeConfig(input.countryCode);
    const missingApi = this.getMissingApiFields(cfg);
    if (missingApi.length > 0) {
      throw new ServiceUnavailableException(
        `Aramex location credentials are not configured (${missingApi.join(', ')})`,
      );
    }
    const client = await this.createSoapClient(cfg.api.locationUrl);
    const response = await this.invokeSoap(
      client.ValidateAddressAsync({
        ClientInfo: this.clientInfoFromConfig(cfg),
        Transaction: this.transaction(),
        Address: {
          Line1: input.line1,
          Line2: input.line2 ?? '',
          Line3: '',
          City: input.city,
          StateOrProvinceCode: '',
          PostCode: input.postcode ?? '',
          CountryCode: input.countryCode.toUpperCase(),
        },
      }),
      'ValidateAddress',
    );
    return response?.ValidateAddressResult ?? response;
  }

  override async getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]> {
    const countryCode = query.countryCode.toUpperCase();
    const cfg = await this.resolveRuntimeConfig(countryCode);
    const subtotal = Number(query.orderSubtotalDecimal) || 0;
    const freeShippingApplied =
      cfg.freeShippingThreshold !== null && subtotal >= cfg.freeShippingThreshold;

    if (freeShippingApplied) {
      return [
        {
          methodId: 'aramex',
          methodCode: 'carrier_aramex',
          providerKey: 'aramex',
          mode: 'AUTOMATED',
          labelAr: this.metadata.nameAr,
          labelEn: this.metadata.nameEn,
          priceDecimal: '0.00',
          freeShippingApplied: true,
          estimatedDaysMin: cfg.estimatedDaysMin,
          estimatedDaysMax: cfg.estimatedDaysMax,
        },
      ];
    }

    const missingApi = this.getMissingApiFields(cfg);
    const shouldCallLiveRates = cfg.automation.useLiveRates && missingApi.length === 0;

    if (!shouldCallLiveRates) {
      if (cfg.mode === 'live' && cfg.automation.useLiveRates && missingApi.length > 0) {
        throw new ServiceUnavailableException(
          `Aramex live credentials are not configured (${missingApi.join(', ')})`,
        );
      }
      return [
        {
          methodId: 'aramex',
          methodCode: 'carrier_aramex',
          providerKey: 'aramex',
          mode: 'AUTOMATED',
          labelAr: this.metadata.nameAr,
          labelEn: this.metadata.nameEn,
          priceDecimal: cfg.flatRate.toFixed(2),
          freeShippingApplied: false,
          estimatedDaysMin: cfg.estimatedDaysMin,
          estimatedDaysMax: cfg.estimatedDaysMax,
        },
      ];
    }

    const { productGroup, productType } = this.resolveProductSelection(cfg, countryCode);
    const client = await this.createSoapClient(cfg.api.ratesUrl);
    const response = await this.invokeSoap(
      client.CalculateRateAsync({
        ClientInfo: this.clientInfoFromConfig(cfg),
        Transaction: this.transaction(),
        OriginAddress: {
          Line1: cfg.sender.line1,
          Line2: cfg.sender.line2,
          Line3: '',
          City: cfg.sender.city,
          StateOrProvinceCode: cfg.sender.state,
          PostCode: cfg.sender.postcode,
          CountryCode: cfg.sender.countryCode || cfg.api.accountCountryCode || 'SA',
        },
        DestinationAddress: {
          Line1: '',
          Line2: '',
          Line3: '',
          City: query.city,
          StateOrProvinceCode: query.region ?? '',
          PostCode: '',
          CountryCode: countryCode,
        },
        ShipmentDetails: {
          Dimensions: {
            Length: cfg.package.lengthCm,
            Width: cfg.package.widthCm,
            Height: cfg.package.heightCm,
            Unit: 'CM',
          },
          ActualWeight: { Unit: 'KG', Value: cfg.package.weightKg },
          ChargeableWeight: { Unit: 'KG', Value: cfg.package.weightKg },
          DescriptionOfGoods: cfg.package.descriptionOfGoods,
          NumberOfPieces: 1,
          ProductGroup: productGroup,
          ProductType: productType,
          PaymentType: 'P',
          PaymentOptions: '',
          CustomsValueAmount: {
            CurrencyCode: query.currencyCode,
            Value: subtotal,
          },
        },
      }),
      'CalculateRate',
    );

    const result = response?.CalculateRateResult ?? response;
    if (result?.HasErrors) {
      const message = extractSoapNotificationMessage(result) || 'Aramex rejected the rate request';
      throw new ServiceUnavailableException(message);
    }
    const amount = result?.TotalAmount?.Value;
    if (typeof amount !== 'number') {
      throw new ServiceUnavailableException('Aramex did not return a valid shipping rate');
    }

    return [
      {
        methodId: 'aramex',
        methodCode: 'carrier_aramex',
        providerKey: 'aramex',
        mode: 'AUTOMATED',
        labelAr: this.metadata.nameAr,
        labelEn: this.metadata.nameEn,
        priceDecimal: amount.toFixed(2),
        freeShippingApplied: false,
        estimatedDaysMin: cfg.estimatedDaysMin,
        estimatedDaysMax: cfg.estimatedDaysMax,
      },
    ];
  }

  override async createShipment(input: CreateShipmentInput): Promise<ShipmentResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      include: {
        items: {
          include: {
            product: { select: { weightGrams: true } },
          },
        },
        customer: {
          select: { firstName: true, lastName: true, phone: true, email: true },
        },
      },
    });
    if (!order) {
      throw new ServiceUnavailableException('Order not found for Aramex shipment');
    }

    const countryCode = order.countryCode.toUpperCase();
    const cfg = await this.resolveRuntimeConfig(countryCode);
    const { weightKg, numberOfPieces } = this.calculatePackageMetrics(order.items, cfg);
    const { consignee, missingFields: missingRecipient } = this.buildConsigneePayload(order);
    const { productGroup, productType } = this.resolveProductSelection(
      cfg,
      consignee.PartyAddress.CountryCode || countryCode,
    );

    const warnings: string[] = [];
    if (!cfg.sender.postcode) warnings.push('sender.postcode is empty');

    if (cfg.mode === 'test') {
      const missingSender = this.getMissingSenderFields(cfg);
      if (missingSender.length > 0) {
        warnings.push(`Missing sender fields (ignored in test mode): ${missingSender.join(', ')}`);
      }
      if (missingRecipient.length > 0) {
        warnings.push(
          `Missing recipient fields (ignored in test mode): ${missingRecipient.join(', ')}`,
        );
      }
      const suffix = randomBytes(4).toString('hex').toUpperCase();
      return {
        carrierName: input.carrierName || this.metadata.nameEn,
        trackingNumber: input.trackingNumber?.trim() || `AMX-TEST-${suffix}`,
        externalShipmentId: input.trackingNumber?.trim() || `AMX-TEST-${suffix}`,
        status: 'READY_FOR_SHIPMENT',
        mode: 'test',
        productGroup,
        productType,
        weightKg,
        numberOfPieces,
        warnings,
      };
    }

    const missingApi = this.getMissingApiFields(cfg);
    if (missingApi.length > 0) {
      throw new ServiceUnavailableException(
        `Aramex live credentials are not configured: ${missingApi.join(', ')}`,
      );
    }

    const missingSender = this.getMissingSenderFields(cfg);
    if (missingSender.length > 0) {
      throw new BadRequestException(
        `Aramex sender settings are incomplete: ${missingSender.join(', ')}`,
      );
    }

    if (missingRecipient.length > 0) {
      throw new BadRequestException(
        `Recipient shipping details are incomplete for Aramex: ${missingRecipient.join(', ')}`,
      );
    }

    const snap =
      order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
        ? (order.shippingAddressSnap as Record<string, unknown>)
        : {};
    const paymentMethod = this.str(snap.paymentMethodKey).toLowerCase();
    const isCod = paymentMethod === 'cod';
    const descriptionOfGoods =
      order.items
        .map((item) => item.productNameEn || item.productNameAr)
        .filter(Boolean)
        .join(', ')
        .slice(0, 100) || cfg.package.descriptionOfGoods;

    const now = new Date();
    const dueDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const client = await this.createSoapClient(cfg.api.shippingUrl);
    const response = await this.invokeSoap(
      client.CreateShipmentsAsync({
        ClientInfo: this.clientInfoFromConfig(cfg),
        Transaction: this.transaction(order.orderNumber, input.orderId),
        Shipments: {
          Shipment: [
            {
              Reference1: order.orderNumber,
              Reference2: input.orderId,
              Reference3: input.autoCreated ? 'AUTO' : 'MANUAL',
              Shipper: this.buildShipperPayload(cfg),
              Consignee: consignee,
              ShippingDateTime: now.toISOString(),
              DueDate: dueDate.toISOString(),
              Comments: input.deliveryNotes?.trim() || order.customerNote?.trim() || '',
              PickupLocation: cfg.sender.pickupLocation,
              OperationsInstructions: '',
              AccountingInstrcutions: '',
              Details: {
                Dimensions: {
                  Length: cfg.package.lengthCm,
                  Width: cfg.package.widthCm,
                  Height: cfg.package.heightCm,
                  Unit: 'CM',
                },
                ActualWeight: { Unit: 'KG', Value: weightKg },
                ChargeableWeight: { Unit: 'KG', Value: weightKg },
                DescriptionOfGoods: descriptionOfGoods,
                GoodsOriginCountry: cfg.sender.countryCode || cfg.api.accountCountryCode || 'SA',
                NumberOfPieces: numberOfPieces,
                ProductGroup: productGroup,
                ProductType: productType,
                PaymentType: isCod ? 'C' : 'P',
                PaymentOptions: isCod ? 'CASH' : '',
                CashOnDeliveryAmount: isCod
                  ? { CurrencyCode: order.currencyCode, Value: Number(order.grandTotal) }
                  : null,
                CustomsValueAmount: {
                  CurrencyCode: order.currencyCode,
                  Value: Number(order.grandTotal),
                },
              },
            },
          ],
        },
        LabelInfo: { ReportID: 9729, ReportType: 'PDF' },
      }),
      'CreateShipments',
    );

    const result = response?.CreateShipmentsResult ?? response;
    if (result?.HasErrors) {
      const message =
        extractSoapNotificationMessage(result) || 'Aramex rejected shipment creation';
      throw new ServiceUnavailableException(message);
    }

    const processed = result?.Shipments?.ProcessedShipment;
    const shipment = Array.isArray(processed) ? processed[0] : processed;
    if (!shipment?.ID || shipment.HasErrors) {
      const shipmentErr = extractSoapNotificationMessage(shipment);
      throw new ServiceUnavailableException(
        shipmentErr || 'Aramex did not return a shipment waybill',
      );
    }

    const rawLabelUrl =
      shipment?.ShipmentLabel?.LabelURL ??
      shipment?.LabelURL ??
      undefined;
    const labelUrl =
      typeof rawLabelUrl === 'string' && isSafeHttpUrl(rawLabelUrl.trim())
        ? rawLabelUrl.trim()
        : undefined;

    return {
      carrierName: input.carrierName || this.metadata.nameEn,
      trackingNumber: String(shipment.ID).trim(),
      externalShipmentId: String(shipment.ID).trim(),
      status: 'READY_FOR_SHIPMENT',
      labelUrl,
      mode: 'live',
      productGroup,
      productType,
      weightKg,
      numberOfPieces,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  override async trackShipment(trackingNumber: string): Promise<TrackingResult | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: { trackingNumber },
      include: {
        order: { select: { countryCode: true } },
        trackingEvents: { orderBy: { occurredAt: 'desc' } },
      },
    });
    if (!shipment) return null;

    const cfg = await this.resolveRuntimeConfig(shipment.order?.countryCode ?? 'SA');
    const missingApi = this.getMissingApiFields(cfg);
    if (missingApi.length > 0) {
      return super.trackShipment(trackingNumber);
    }

    try {
      const client = await this.createSoapClient(cfg.api.trackingUrl);
      const response = await this.invokeSoap(
        client.TrackShipmentsAsync({
          ClientInfo: this.clientInfoFromConfig(cfg),
          Transaction: this.transaction(trackingNumber),
          Shipments: { string: [trackingNumber] },
          GetLastTrackingUpdateOnly: false,
        }),
        'TrackShipments',
      );
      const result = response?.TrackShipmentsResult ?? response;
      if (result?.HasErrors) {
        return super.trackShipment(trackingNumber);
      }

      const dictionaries = result?.TrackingResults?.KeyValueOfstringArrayOfTrackingResultmFAkxlpY;
      const entries = Array.isArray(dictionaries)
        ? dictionaries
        : dictionaries
          ? [dictionaries]
          : [];
      const updates: Array<{
        WaybillNumber?: string;
        UpdateCode?: string;
        UpdateDescription?: string;
        UpdateDateTime?: string;
        UpdateLocation?: string;
        Comments?: string;
      }> = [];
      for (const entry of entries) {
        const value = entry?.Value?.TrackingResult ?? entry?.Value;
        if (Array.isArray(value)) updates.push(...value);
        else if (value) updates.push(value);
      }

      if (updates.length === 0) {
        return super.trackShipment(trackingNumber);
      }

      return {
        trackingNumber,
        carrierName: shipment.carrierName,
        status: this.mapTrackingStatus(updates[0].UpdateCode),
        events: updates.map((update) => ({
          status: update.UpdateCode || update.UpdateDescription || 'UPDATE',
          location: update.UpdateLocation ?? null,
          description: update.UpdateDescription || update.Comments || 'Aramex tracking update',
          occurredAt: update.UpdateDateTime
            ? new Date(update.UpdateDateTime).toISOString()
            : new Date().toISOString(),
        })),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(
        `Aramex tracking fallback to cached events for ${trackingNumber}: ${message}`,
      );
      return super.trackShipment(trackingNumber);
    }
  }
}
