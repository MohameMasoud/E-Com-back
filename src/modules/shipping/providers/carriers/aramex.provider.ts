import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { createClientAsync, type Client } from 'soap';
import { ConfigService } from '@nestjs/config';
import { ShippingStatus } from '@prisma/client';
import { ServiceUnavailableException } from '@nestjs/common';
import type { AppEnv } from '../../../../config/env.validation';
import { PrismaService } from '../../../../database/prisma.service';
import { CryptoVaultService } from '../../../security/crypto-vault.service';
import { BaseCarrierShippingAdapter, type CarrierMetadata } from './base-carrier.provider';
import type {
  CreateShipmentInput,
  ShippingRateOption,
  ShippingRateQuery,
  ShipmentResult,
  TrackingResult,
} from '../../contracts/shipping-provider.interface';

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

  private clientInfo(runtime: Record<string, string>) {
    return {
      UserName: this.credential(runtime, 'username', 'ARAMEX_USERNAME'),
      Password: this.credential(runtime, 'password', 'ARAMEX_PASSWORD'),
      Version: 'v1',
      AccountNumber: this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER'),
      AccountPin: this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN'),
      AccountEntity: this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY'),
      AccountCountryCode:
        this.credential(runtime, 'accountCountryCode', 'ARAMEX_ACCOUNT_COUNTRY_CODE') || 'SA',
    };
  }

  private transaction() {
    return {
      Reference1: '',
      Reference2: '',
      Reference3: '',
      Reference4: '',
      Reference5: '',
    };
  }

  private async createSoapClient(serviceUrl: string): Promise<Client> {
    const wsdlUrl = `${serviceUrl}?wsdl`;
    const client = await createClientAsync(wsdlUrl);
    client.setEndpoint(serviceUrl);
    return client;
  }

  private carrierMode(countryCode: string) {
    return this.prisma.storeSetting
      .findUnique({
        where: { key: countryCode === 'SA' ? 'shipping_config' : `shipping_config_${countryCode}` },
        select: { value: true },
      })
      .then((setting) => {
        const raw = setting?.value as { carriers?: Array<{ key?: string; mode?: string }> } | undefined;
        return raw?.carriers?.find((carrier) => carrier.key === 'aramex')?.mode === 'live'
          ? 'live'
          : 'test';
      });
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

  async fetchCities(countryCode: string, state = '', nameStartsWith = '') {
    const runtime = await this.runtimeCredentials();
    const configured =
      this.credential(runtime, 'username', 'ARAMEX_USERNAME') &&
      this.credential(runtime, 'password', 'ARAMEX_PASSWORD') &&
      this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER') &&
      this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN') &&
      this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY');
    if (!configured) {
      throw new ServiceUnavailableException('Aramex location credentials are not configured');
    }
    const client = await this.createSoapClient(
      this.credential(runtime, 'locationUrl', 'ARAMEX_LOCATION_URL') ||
        'https://ws.aramex.net/ShippingAPI/Location/Service_1_0.svc',
    );
    const [response] = await client.FetchCitiesAsync({
      ClientInfo: this.clientInfo(runtime),
      Transaction: this.transaction(),
      CountryCode: countryCode.toUpperCase(),
      State: state,
      NameStartsWith: nameStartsWith,
    });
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
    const runtime = await this.runtimeCredentials();
    const configured =
      this.credential(runtime, 'username', 'ARAMEX_USERNAME') &&
      this.credential(runtime, 'password', 'ARAMEX_PASSWORD') &&
      this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER') &&
      this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN') &&
      this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY');
    if (!configured) {
      throw new ServiceUnavailableException('Aramex location credentials are not configured');
    }
    const client = await this.createSoapClient(
      this.credential(runtime, 'locationUrl', 'ARAMEX_LOCATION_URL') ||
        'https://ws.aramex.net/ShippingAPI/Location/Service_1_0.svc',
    );
    const [response] = await client.ValidateAddressAsync({
      ClientInfo: this.clientInfo(runtime),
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
    });
    return response?.ValidateAddressResult ?? response;
  }

  override async getRates(query: ShippingRateQuery): Promise<ShippingRateOption[]> {
    const countryCode = query.countryCode.toUpperCase();
    const runtime = await this.runtimeCredentials();
    const configured =
      this.credential(runtime, 'username', 'ARAMEX_USERNAME') &&
      this.credential(runtime, 'password', 'ARAMEX_PASSWORD') &&
      this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER') &&
      this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN') &&
      this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY');
    if (!configured) {
      if ((await this.carrierMode(countryCode)) === 'live') {
        throw new ServiceUnavailableException('Aramex live credentials are not configured');
      }
      return [];
    }

    const client = await this.createSoapClient(
      this.credential(runtime, 'ratesUrl', 'ARAMEX_RATES_URL') ||
        'https://ws.aramex.net/shippingapi/ratecalculator/service_1_0.svc',
    );
    const [response] = await client.CalculateRateAsync({
      ClientInfo: this.clientInfo(runtime),
      Transaction: this.transaction(),
      OriginAddress: {
        Line1: this.credential(runtime, 'originLine1', 'ARAMEX_ORIGIN_LINE1'),
        Line2: this.credential(runtime, 'originLine2', 'ARAMEX_ORIGIN_LINE2'),
        Line3: '',
        City: this.credential(runtime, 'originCity', 'ARAMEX_ORIGIN_CITY'),
        StateOrProvinceCode: '',
        PostCode: this.credential(runtime, 'originPostcode', 'ARAMEX_ORIGIN_POSTCODE'),
        CountryCode:
          this.credential(runtime, 'accountCountryCode', 'ARAMEX_ACCOUNT_COUNTRY_CODE') || 'SA',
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
          Length: Number(this.credential(runtime, 'packageLength', 'ARAMEX_PACKAGE_LENGTH')) || 20,
          Width: Number(this.credential(runtime, 'packageWidth', 'ARAMEX_PACKAGE_WIDTH')) || 20,
          Height: Number(this.credential(runtime, 'packageHeight', 'ARAMEX_PACKAGE_HEIGHT')) || 20,
          Unit: 'CM',
        },
        ActualWeight: { Unit: 'KG', Value: Number(this.credential(runtime, 'packageWeightKg', 'ARAMEX_PACKAGE_WEIGHT_KG')) || 1 },
        ChargeableWeight: { Unit: 'KG', Value: Number(this.credential(runtime, 'packageWeightKg', 'ARAMEX_PACKAGE_WEIGHT_KG')) || 1 },
        DescriptionOfGoods: 'Online store order',
        NumberOfPieces: 1,
        ProductGroup: 'EXP',
        ProductType: 'PDX',
        PaymentType: 'P',
        PaymentOptions: '',
        CustomsValueAmount: {
          CurrencyCode: query.currencyCode,
          Value: Number(query.orderSubtotalDecimal) || 0,
        },
      },
    });

    const result = response?.CalculateRateResult ?? response;
    if (result?.HasErrors) {
      const message =
        result.Notifications?.Notification?.Message ||
        result.Notifications?.Notification?.[0]?.Message ||
        'Aramex rejected the rate request';
      throw new ServiceUnavailableException(message);
    }
    const amount = result?.TotalAmount?.Value;
    if (typeof amount !== 'number') {
      throw new ServiceUnavailableException('Aramex did not return a valid shipping rate');
    }

    return [{
      methodId: 'aramex',
      methodCode: 'carrier_aramex',
      providerKey: 'aramex',
      mode: 'AUTOMATED',
      labelAr: this.metadata.nameAr,
      labelEn: this.metadata.nameEn,
      priceDecimal: amount.toFixed(2),
      freeShippingApplied: false,
      estimatedDaysMin: 2,
      estimatedDaysMax: 4,
    }];
  }

  override async createShipment(input: CreateShipmentInput): Promise<ShipmentResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: input.orderId },
      include: { items: true },
    });
    if (!order) throw new ServiceUnavailableException('Order not found for Aramex shipment');

    const countryCode = order.countryCode.toUpperCase();
    const mode = await this.carrierMode(countryCode);
    if (mode === 'test') {
      const suffix = randomBytes(4).toString('hex').toUpperCase();
      return {
        carrierName: input.carrierName || this.metadata.nameEn,
        trackingNumber: `AMX-TEST-${suffix}`,
        externalShipmentId: `AMX-TEST-${suffix}`,
        status: 'READY_FOR_SHIPMENT',
      };
    }
    const runtime = await this.runtimeCredentials();
    const configured =
      this.credential(runtime, 'username', 'ARAMEX_USERNAME') &&
      this.credential(runtime, 'password', 'ARAMEX_PASSWORD') &&
      this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER') &&
      this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN') &&
      this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY');
    if (!configured) {
      throw new ServiceUnavailableException('Aramex live credentials are not configured');
    }

    const snap =
      order.shippingAddressSnap && typeof order.shippingAddressSnap === 'object'
        ? (order.shippingAddressSnap as Record<string, unknown>)
        : {};
    const recipient = String(snap.recipient ?? snap.customerName ?? 'Customer');
    const phone = String(snap.phone ?? order.guestPhone ?? '');
    const email = String(snap.email ?? order.guestEmail ?? '');
    const city = String(snap.city ?? '');
    const address = String(snap.address ?? snap.street ?? '');
    const paymentMethod = String(snap.paymentMethodKey ?? '').trim().toLowerCase();
    const cod = paymentMethod === 'cod';
    const weight = Number(this.credential(runtime, 'packageWeightKg', 'ARAMEX_PACKAGE_WEIGHT_KG')) || 1;

    const client = await this.createSoapClient(
      this.credential(runtime, 'shippingUrl', 'ARAMEX_SHIPPING_URL') ||
        'https://ws.aramex.net/shippingapi/shipping/service_1_0.svc',
    );
    const [response] = await client.CreateShipmentsAsync({
      ClientInfo: this.clientInfo(runtime),
      Transaction: this.transaction(),
      Shipments: {
        Shipment: [{
          Reference1: order.orderNumber,
          Reference2: input.orderId,
          Reference3: '',
          Shipper: {
            Reference1: '',
            Reference2: '',
            AccountNumber: this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER'),
            PartyAddress: {
              Line1: this.credential(runtime, 'originLine1', 'ARAMEX_ORIGIN_LINE1'),
              Line2: this.credential(runtime, 'originLine2', 'ARAMEX_ORIGIN_LINE2'),
              Line3: '',
              City: this.credential(runtime, 'originCity', 'ARAMEX_ORIGIN_CITY'),
              StateOrProvinceCode: '',
              PostCode: this.credential(runtime, 'originPostcode', 'ARAMEX_ORIGIN_POSTCODE'),
              CountryCode:
                this.credential(runtime, 'accountCountryCode', 'ARAMEX_ACCOUNT_COUNTRY_CODE') || 'SA',
            },
            Contact: { PersonName: '', PhoneNumber1: '', PhoneNumber2: '', EmailAddress: '', Type: '' },
          },
          Consignee: {
            Reference1: '',
            Reference2: '',
            AccountNumber: '',
            PartyAddress: {
              Line1: address,
              Line2: '',
              Line3: '',
              City: city,
              StateOrProvinceCode: '',
              PostCode: '',
              CountryCode: countryCode,
            },
            Contact: {
              PersonName: recipient,
              PhoneNumber1: phone,
              PhoneNumber2: '',
              EmailAddress: email,
              Type: 'P',
            },
          },
          ShippingDateTime: new Date().toISOString(),
          DueDate: null,
          Comments: input.deliveryNotes ?? '',
          PickupLocation: '',
          OperationsInstructions: '',
          AccountingInstrcutions: '',
          Details: {
            Dimensions: {
              Length: Number(this.credential(runtime, 'packageLength', 'ARAMEX_PACKAGE_LENGTH')) || 20,
              Width: Number(this.credential(runtime, 'packageWidth', 'ARAMEX_PACKAGE_WIDTH')) || 20,
              Height: Number(this.credential(runtime, 'packageHeight', 'ARAMEX_PACKAGE_HEIGHT')) || 20,
              Unit: 'CM',
            },
            ActualWeight: { Unit: 'KG', Value: weight },
            ChargeableWeight: { Unit: 'KG', Value: weight },
            DescriptionOfGoods: order.items.map((item) => item.productNameEn).join(', ') || 'Online store order',
            GoodsOriginCountry:
              this.credential(runtime, 'accountCountryCode', 'ARAMEX_ACCOUNT_COUNTRY_CODE') || 'SA',
            NumberOfPieces: 1,
            ProductGroup: 'EXP',
            ProductType: 'PDX',
            PaymentType: cod ? 'C' : 'P',
            PaymentOptions: cod ? 'CASH' : '',
            CashOnDeliveryAmount: cod
              ? { CurrencyCode: order.currencyCode, Value: Number(order.grandTotal) }
              : null,
            CustomsValueAmount: {
              CurrencyCode: order.currencyCode,
              Value: Number(order.grandTotal),
            },
          },
        }],
      },
      LabelInfo: { ReportID: 9729, ReportType: 'PDF' },
    });

    const result = response?.CreateShipmentsResult ?? response;
    if (result?.HasErrors) {
      const notification = result?.Notifications?.Notification;
      const message = Array.isArray(notification)
        ? notification.map((item: { Message?: string }) => item.Message).filter(Boolean).join('; ')
        : notification?.Message;
      throw new ServiceUnavailableException(message || 'Aramex rejected shipment creation');
    }
    const processed = result?.Shipments?.ProcessedShipment;
    const shipment = Array.isArray(processed) ? processed[0] : processed;
    if (!shipment?.ID || shipment.HasErrors) {
      throw new ServiceUnavailableException('Aramex did not return a shipment waybill');
    }
    return {
      carrierName: input.carrierName || this.metadata.nameEn,
      trackingNumber: shipment.ID,
      externalShipmentId: shipment.ID,
      status: 'READY_FOR_SHIPMENT',
    };
  }

  override async trackShipment(trackingNumber: string): Promise<TrackingResult | null> {
    const shipment = await this.prisma.shipment.findFirst({
      where: { trackingNumber },
      include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } },
    });
    if (!shipment) return null;

    const runtime = await this.runtimeCredentials();
    const configured =
      this.credential(runtime, 'username', 'ARAMEX_USERNAME') &&
      this.credential(runtime, 'password', 'ARAMEX_PASSWORD') &&
      this.credential(runtime, 'accountNumber', 'ARAMEX_ACCOUNT_NUMBER') &&
      this.credential(runtime, 'accountPin', 'ARAMEX_ACCOUNT_PIN') &&
      this.credential(runtime, 'accountEntity', 'ARAMEX_ACCOUNT_ENTITY');
    if (!configured) return super.trackShipment(trackingNumber);

    const client = await this.createSoapClient(
      this.credential(runtime, 'trackingUrl', 'ARAMEX_TRACKING_URL') ||
        'https://ws.aramex.net/shippingapi/tracking/service_1_0.svc',
    );
    const [response] = await client.TrackShipmentsAsync({
      ClientInfo: this.clientInfo(runtime),
      Transaction: this.transaction(),
      Shipments: { string: [trackingNumber] },
      GetLastTrackingUpdateOnly: false,
    });
    const result = response?.TrackShipmentsResult ?? response;
    if (result?.HasErrors) return super.trackShipment(trackingNumber);

    const dictionaries = result?.TrackingResults?.KeyValueOfstringArrayOfTrackingResultmFAkxlpY;
    const entries = Array.isArray(dictionaries) ? dictionaries : dictionaries ? [dictionaries] : [];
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

    return {
      trackingNumber,
      carrierName: shipment.carrierName,
      status: updates.length > 0
        ? this.mapTrackingStatus(updates[0].UpdateCode)
        : shipment.status,
      events: updates.map((update) => ({
        status: update.UpdateCode || update.UpdateDescription || 'UPDATE',
        location: update.UpdateLocation ?? null,
        description: update.UpdateDescription || update.Comments || 'Aramex tracking update',
        occurredAt: update.UpdateDateTime
          ? new Date(update.UpdateDateTime).toISOString()
          : new Date().toISOString(),
      })),
    };
  }
}
