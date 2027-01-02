import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createClientAsync } from 'soap';
import type { AppEnv } from '../src/config/env.validation';
import type { PrismaService } from '../src/database/prisma.service';
import type { CryptoVaultService } from '../src/modules/security/crypto-vault.service';
import { AramexShippingProvider } from '../src/modules/shipping/providers/carriers/aramex.provider';
import { ShippingConfigService } from '../src/modules/shipping/shipping-config.service';
import { ShippingService } from '../src/modules/shipping/shipping.service';

jest.mock('soap', () => ({
  createClientAsync: jest.fn(),
}));

const mockedCreateClientAsync = createClientAsync as jest.MockedFunction<typeof createClientAsync>;

describe('Aramex Automated Shipping Integration', () => {
  const baseShippingSetting = {
    mode: 'carrier',
    carriers: [
      {
        key: 'aramex',
        enabled: true,
        isDefault: true,
        mode: 'live',
        flatRate: 28,
        freeShippingThreshold: 350,
        estimatedDaysMin: 2,
        estimatedDaysMax: 4,
      },
    ],
    aramexSettings: {
      sender: {
        name: 'Store Warehouse',
        company: 'Oud Store LLC',
        phone: '+966501112222',
        phone2: '+966501113333',
        email: 'shipping@oudstore.sa',
        countryCode: 'SA',
        state: 'Riyadh',
        city: 'Riyadh',
        line1: 'King Fahd Road 10',
        line2: 'Al Olaya',
        postcode: '12211',
        pickupLocation: 'Warehouse Gate 2',
      },
      package: {
        lengthCm: 25,
        widthCm: 20,
        heightCm: 15,
        weightKg: 1.5,
        descriptionOfGoods: 'Perfume Order',
        productGroup: 'AUTO',
        productType: '',
      },
      automation: {
        autoCreateOnPaid: true,
        autoCreateOnConfirm: true,
        autoCreateOnCod: true,
        useLiveRates: false,
      },
    },
  };

  const baseVaultCreds = {
    username: 'aramex@oudstore.sa',
    password: 'secret-password',
    accountNumber: '123456',
    accountPin: '998877',
    accountEntity: 'RUH',
    accountCountryCode: 'SA',
  };

  const makeConfig = (overrides: Record<string, string> = {}) =>
    ({
      get: jest.fn((key: string) => overrides[key] ?? ''),
    }) as unknown as ConfigService<AppEnv, true>;

  const makeVault = (creds: Record<string, string> | null = baseVaultCreds) =>
    ({
      getDecryptedCredentials: jest.fn().mockResolvedValue(creds),
      getVaultMeta: jest.fn().mockResolvedValue({
        hasStoredVault: Boolean(creds),
        maskedKeyHints: {},
        validationStatus: 'PENDING',
        validationMessage: null,
        validatedAt: null,
      }),
      maskCredentialsMap: jest.fn().mockReturnValue({ username: 'ar***sa' }),
      setValidationMeta: jest.fn().mockImplementation(async (_d, _k, meta) => ({
        ...meta,
        validatedAt: '2027-01-02T00:00:00.000Z',
      })),
    }) as unknown as CryptoVaultService;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends saved sender info, customer-fallback recipient, dynamic weight, DOM/ONP, and returns LabelURL', async () => {
    const createShipmentsAsync = jest.fn().mockResolvedValue([
      {
        CreateShipmentsResult: {
          HasErrors: false,
          Shipments: {
            ProcessedShipment: {
              ID: '44556677889',
              HasErrors: false,
              ShipmentLabel: { LabelURL: 'https://ws.aramex.net/labels/44556677889.pdf' },
            },
          },
        },
      },
    ]);
    mockedCreateClientAsync.mockResolvedValue({
      setEndpoint: jest.fn(),
      CreateShipmentsAsync: createShipmentsAsync,
    } as never);

    const prisma = {
      storeSetting: {
        findUnique: jest.fn().mockResolvedValue({ value: baseShippingSetting }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-1',
          orderNumber: 'ORD-20270102-AAA111',
          countryCode: 'SA',
          currencyCode: 'SAR',
          grandTotal: 420,
          guestPhone: null,
          guestEmail: null,
          customerNote: 'Call before delivery',
          shippingAddressSnap: {
            city: 'Jeddah',
            address: 'Prince Sultan Rd 55',
            district: 'Al Rawdah',
            region: 'Makkah',
            postalCode: '23434',
            paymentMethodKey: 'cod',
          },
          customer: {
            firstName: 'Ahmed',
            lastName: 'Ali',
            phone: '0551234567',
            email: 'ahmed@example.com',
          },
          items: [
            { productNameEn: 'Royal Oud 100ml', productNameAr: 'عود ملكي', quantity: 2, product: { weightGrams: 350 } },
            { productNameEn: 'Amber Musk 50ml', productNameAr: 'مسك العنبر', quantity: 1, product: { weightGrams: 200 } },
          ],
        }),
      },
    } as unknown as PrismaService;

    const provider = new AramexShippingProvider(prisma, makeConfig(), makeVault());
    const result = await provider.createShipment({
      orderId: 'order-1',
      carrierName: 'Aramex',
      autoCreated: true,
    });

    expect(result.trackingNumber).toBe('44556677889');
    expect(result.labelUrl).toBe('https://ws.aramex.net/labels/44556677889.pdf');
    expect(result.productGroup).toBe('DOM');
    expect(result.productType).toBe('ONP');
    expect(result.weightKg).toBe(0.9);
    expect(result.numberOfPieces).toBe(3);

    const payload = createShipmentsAsync.mock.calls[0][0];
    const shipment = payload.Shipments.Shipment[0];
    expect(shipment.Shipper.Contact.PersonName).toBe('Store Warehouse');
    expect(shipment.Shipper.Contact.CompanyName).toBe('Oud Store LLC');
    expect(shipment.Shipper.Contact.PhoneNumber1).toBe('+966501112222');
    expect(shipment.Shipper.Contact.EmailAddress).toBe('shipping@oudstore.sa');
    expect(shipment.Shipper.PartyAddress.Line1).toBe('King Fahd Road 10');
    expect(shipment.Shipper.PartyAddress.StateOrProvinceCode).toBe('Riyadh');
    expect(shipment.PickupLocation).toBe('Warehouse Gate 2');

    expect(shipment.Consignee.Contact.PersonName).toBe('Ahmed Ali');
    expect(shipment.Consignee.Contact.PhoneNumber1).toBe('0551234567');
    expect(shipment.Consignee.Contact.EmailAddress).toBe('ahmed@example.com');
    expect(shipment.Consignee.PartyAddress.Line2).toBe('Al Rawdah');
    expect(shipment.Consignee.PartyAddress.StateOrProvinceCode).toBe('Makkah');
    expect(shipment.Consignee.PartyAddress.PostCode).toBe('23434');
    expect(shipment.Details.ActualWeight.Value).toBe(0.9);
    expect(shipment.Details.NumberOfPieces).toBe(3);
    expect(shipment.Details.ProductGroup).toBe('DOM');
    expect(shipment.Details.ProductType).toBe('ONP');
    expect(shipment.Details.PaymentType).toBe('C');
    expect(shipment.Details.CashOnDeliveryAmount).toEqual({ CurrencyCode: 'SAR', Value: 420 });
  });

  it('auto-selects EXP/PDX for cross-border shipments and rejects missing recipient fields in live mode', async () => {
    const prisma = {
      storeSetting: {
        findUnique: jest.fn().mockResolvedValue({ value: baseShippingSetting }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-eg-1',
          orderNumber: 'ORD-EG-1',
          countryCode: 'EG',
          currencyCode: 'EGP',
          grandTotal: 1500,
          guestPhone: null,
          guestEmail: null,
          shippingAddressSnap: { city: '', address: '' },
          customer: null,
          items: [],
        }),
      },
    } as unknown as PrismaService;

    const provider = new AramexShippingProvider(prisma, makeConfig(), makeVault());
    const cfg = await provider.resolveRuntimeConfig('EG');
    expect(provider.resolveProductSelection(cfg, 'EG')).toEqual({
      productGroup: 'EXP',
      productType: 'PDX',
    });

    await expect(
      provider.createShipment({ orderId: 'order-eg-1', carrierName: 'Aramex' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('autoCreateAramexShipmentForOrder is idempotent and safely records errors without throwing', async () => {
    const orderUpdate = jest.fn().mockResolvedValue({});
    const prisma = {
      order: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            id: 'order-dup',
            orderNumber: 'ORD-DUP',
            countryCode: 'SA',
            orderStatus: 'CONFIRMED',
            shippingStatus: 'READY_FOR_SHIPMENT',
            shippingAddressSnap: { shippingMode: 'carrier', carrierKey: 'aramex' },
            shipments: [{ id: 'ship-1', trackingNumber: 'AMX-999' }],
          })
          .mockResolvedValueOnce({
            id: 'order-fail',
            orderNumber: 'ORD-FAIL',
            countryCode: 'SA',
            orderStatus: 'CONFIRMED',
            shippingStatus: 'NOT_SHIPPED',
            shippingAddressSnap: { shippingMode: 'carrier', carrierKey: 'aramex' },
            shipments: [],
          })
          .mockResolvedValueOnce({
            id: 'order-fail',
            orderStatus: 'CONFIRMED',
            shippingStatus: 'NOT_SHIPPED',
            shippingAddressSnap: { shippingMode: 'carrier', carrierKey: 'aramex' },
            shipments: [],
          })
          .mockResolvedValueOnce({
            shippingAddressSnap: { shippingMode: 'carrier', carrierKey: 'aramex' },
          }),
        update: orderUpdate,
      },
      storeSetting: {
        findUnique: jest.fn().mockResolvedValue({ value: baseShippingSetting }),
      },
    } as unknown as PrismaService;

    const registry = {
      getAdapter: jest.fn().mockReturnValue({
        createShipment: jest.fn().mockRejectedValue(new Error('SOAP network unreachable')),
      }),
      listAll: jest.fn(),
    };

    const service = new ShippingService(prisma, registry as never, makeVault());

    const dupOutcome = await service.autoCreateAramexShipmentForOrder('order-dup', 'PAYMENT_PAID');
    expect(dupOutcome.created).toBe(false);
    expect(dupOutcome.alreadyExists).toBe(true);
    expect(dupOutcome.trackingNumber).toBe('AMX-999');

    const failOutcome = await service.autoCreateAramexShipmentForOrder('order-fail', 'PAYMENT_PAID');
    expect(failOutcome.created).toBe(false);
    expect(failOutcome.reason).toContain('SOAP network unreachable');
    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'order-fail' },
        data: expect.objectContaining({
          shippingAddressSnap: expect.objectContaining({
            aramexAutoError: expect.objectContaining({
              trigger: 'PAYMENT_PAID',
              message: 'SOAP network unreachable',
            }),
          }),
        }),
      }),
    );
  });

  it('ShippingConfigService delegates validateCarrierCredentials to adapter.validateConnection', async () => {
    const prisma = {
      storeSetting: {
        findUnique: jest.fn().mockResolvedValue({ value: baseShippingSetting }),
      },
    } as unknown as PrismaService;
    const validateConnection = jest.fn().mockResolvedValue({
      ok: false,
      message: 'بيانات المرسل في إعدادات أرامكس غير مكتملة: sender.phone',
      missingFields: ['sender.phone'],
    });
    const aramexAdapter = {
      providerKey: 'aramex',
      metadata: { key: 'aramex', nameEn: 'Aramex', requiredEnvKeys: [] },
      isConfiguredOnBackend: jest.fn().mockReturnValue(true),
      validateConnection,
    };

    const cfgService = new ShippingConfigService(prisma, makeVault(), aramexAdapter as never);
    const res = await cfgService.validateCarrierCredentials('aramex', 'SA');

    expect(validateConnection).toHaveBeenCalledWith('SA');
    expect(res.validationStatus).toBe('INVALID');
    expect((res as { missingFields?: string[] }).missingFields).toEqual(['sender.phone']);
  });
});
