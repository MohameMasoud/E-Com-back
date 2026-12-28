import { z } from 'zod';

export const envSchema = z.object({
  APP_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FRONTEND_URL: z.string().url().default('http://localhost:3001'),
  DASHBOARD_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DIRECT_DATABASE_URL: z.string().min(1, 'DIRECT_DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  DEFAULT_COUNTRY: z.string().length(2).default('SA'),
  DEFAULT_CURRENCY: z.string().length(3).default('SAR'),
  DEFAULT_LOCALE: z.string().min(2).default('ar-SA'),
  DEFAULT_TIMEZONE: z.string().min(2).default('Asia/Riyadh'),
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
