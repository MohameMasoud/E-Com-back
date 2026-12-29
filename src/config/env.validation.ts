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
