import { randomBytes } from 'crypto';
import { z } from 'zod';

const fallbackJwtSecret = randomBytes(32).toString('hex');
const fallbackJwtRefreshSecret = randomBytes(32).toString('hex');

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const originListSchema = z
  .string()
  .refine(
    (val) =>
      val
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .every((entry) => z.string().url().safeParse(entry).success),
    'Must be a valid URL or comma-separated list of valid URLs',
  );

export const envSchema = z.object({
  APP_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'staging', 'production', 'test']).default('development'),
  ),
  APP_PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(65535).default(3000),
  ),
  FRONTEND_URL: z.preprocess(
    emptyToUndefined,
    originListSchema.default('http://localhost:3000'),
  ),
  DASHBOARD_URL: z.preprocess(
    emptyToUndefined,
    originListSchema.default('http://localhost:3000'),
  ),
  DATABASE_URL: z.string().optional().default(''),
  DIRECT_DATABASE_URL: z.string().optional().default(''),
  JWT_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(32, 'JWT_SECRET must be at least 32 characters').default(fallbackJwtSecret),
  ),
  JWT_REFRESH_SECRET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters')
      .default(fallbackJwtRefreshSecret),
  ),
  DEFAULT_COUNTRY: z.preprocess(emptyToUndefined, z.string().length(2).default('SA')),
  DEFAULT_CURRENCY: z.preprocess(emptyToUndefined, z.string().length(3).default('SAR')),
  DEFAULT_LOCALE: z.preprocess(emptyToUndefined, z.string().min(2).default('ar-SA')),
  DEFAULT_TIMEZONE: z.preprocess(emptyToUndefined, z.string().min(2).default('Asia/Riyadh')),
  MOYASAR_SECRET_KEY: z.string().optional().default(''),
  MOYASAR_PUBLISHABLE_KEY: z.string().optional().default(''),
  MOYASAR_WEBHOOK_SECRET: z.string().optional().default(''),
  XPAY_SECRET_KEY: z.string().optional().default(''),
  XPAY_WEBHOOK_SECRET: z.string().optional().default(''),
  TAP_SECRET_KEY: z.string().optional().default(''),
  TAP_PUBLISHABLE_KEY: z.string().optional().default(''),
  TAP_WEBHOOK_SECRET: z.string().optional().default(''),
  HYPERPAY_ACCESS_TOKEN: z.string().optional().default(''),
  HYPERPAY_ENTITY_ID: z.string().optional().default(''),
  TABBY_SECRET_KEY: z.string().optional().default(''),
  TABBY_PUBLIC_KEY: z.string().optional().default(''),
  TABBY_MERCHANT_CODE: z.string().optional().default(''),
  TAMARA_API_TOKEN: z.string().optional().default(''),
  TAMARA_NOTIFICATION_TOKEN: z.string().optional().default(''),
  STCPAY_MERCHANT_ID: z.string().optional().default(''),
  STCPAY_SECRET_KEY: z.string().optional().default(''),
  ARAMEX_USERNAME: z.string().optional().default(''),
  ARAMEX_PASSWORD: z.string().optional().default(''),
  ARAMEX_ACCOUNT_NUMBER: z.string().optional().default(''),
  ARAMEX_ACCOUNT_PIN: z.string().optional().default(''),
  ARAMEX_ACCOUNT_ENTITY: z.string().optional().default(''),
  ARAMEX_ACCOUNT_COUNTRY_CODE: z.string().optional().default('SA'),
  ARAMEX_BASE_URL: z.string().optional().default(''),
  ARAMEX_LOCATION_URL: z.string().optional().default('https://ws.aramex.net/ShippingAPI/Location/Service_1_0.svc'),
  ARAMEX_RATES_URL: z.string().optional().default('https://ws.aramex.net/shippingapi/ratecalculator/service_1_0.svc'),
  ARAMEX_SHIPPING_URL: z.string().optional().default('https://ws.aramex.net/shippingapi/shipping/service_1_0.svc'),
  ARAMEX_TRACKING_URL: z.string().optional().default('https://ws.aramex.net/shippingapi/tracking/service_1_0.svc'),
  ARAMEX_ORIGIN_LINE1: z.string().optional().default(''),
  ARAMEX_ORIGIN_LINE2: z.string().optional().default(''),
  ARAMEX_ORIGIN_CITY: z.string().optional().default(''),
  ARAMEX_ORIGIN_POSTCODE: z.string().optional().default(''),
  ARAMEX_ORIGIN_STATE: z.string().optional().default(''),
  ARAMEX_ORIGIN_COUNTRY_CODE: z.string().optional().default(''),
  ARAMEX_ORIGIN_CONTACT_NAME: z.string().optional().default(''),
  ARAMEX_ORIGIN_COMPANY: z.string().optional().default(''),
  ARAMEX_ORIGIN_PHONE: z.string().optional().default(''),
  ARAMEX_ORIGIN_EMAIL: z.string().optional().default(''),
  ARAMEX_PICKUP_LOCATION: z.string().optional().default(''),
  ARAMEX_PRODUCT_GROUP: z.string().optional().default(''),
  ARAMEX_PRODUCT_TYPE: z.string().optional().default(''),
  ARAMEX_AUTO_CREATE_SHIPMENT: z.string().optional().default('true'),
  ARAMEX_PACKAGE_LENGTH: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(20)),
  ARAMEX_PACKAGE_WIDTH: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(20)),
  ARAMEX_PACKAGE_HEIGHT: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(20)),
  ARAMEX_PACKAGE_WEIGHT_KG: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(1)),
  SMSA_API_KEY: z.string().optional().default(''),
  SMSA_PASSKEY: z.string().optional().default(''),
  SMSA_BASE_URL: z.string().optional().default(''),
  DHL_API_KEY: z.string().optional().default(''),
  DHL_API_SECRET: z.string().optional().default(''),
  DHL_ACCOUNT_NUMBER: z.string().optional().default(''),
  DHL_BASE_URL: z.string().optional().default(''),
  SPL_API_KEY: z.string().optional().default(''),
  SPL_ACCOUNT_NUMBER: z.string().optional().default(''),
  SPL_BASE_URL: z.string().optional().default(''),
  REDBOX_API_KEY: z.string().optional().default(''),
  REDBOX_ORG_ID: z.string().optional().default(''),
  REDBOX_BASE_URL: z.string().optional().default(''),
  VAULT_MASTER_KEY: z.string().optional().default(''),
  VAULT_KEY_ID: z.string().optional().default(''),
  VAULT_RSA_PRIVATE_KEY_PEM: z.string().optional().default(''),
  VAULT_RSA_PUBLIC_KEY_PEM: z.string().optional().default(''),
  OTP_PEPPER: z.string().optional().default(''),
  OTP_SMS_WEBHOOK_URL: z.string().optional().default(''),
  OTP_EMAIL_WEBHOOK_URL: z.string().optional().default(''),
  ADMIN_2FA_ENABLED: z.string().optional().default('false'),
});

export type AppEnv = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): AppEnv {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid backend environment configuration: ${formatted}`);
  }
  return result.data;
}
