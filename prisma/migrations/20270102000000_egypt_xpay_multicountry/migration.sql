ALTER TABLE "products"
ADD COLUMN "regular_price_egp" DECIMAL(12, 2),
ADD COLUMN "sale_price_egp" DECIMAL(12, 2);

ALTER TABLE "orders"
ADD COLUMN "guest_payment_token_hash" VARCHAR(64);

INSERT INTO "currencies" (
  "code", "name_ar", "name_en", "symbol_ar", "symbol_en",
  "minor_unit_precision", "is_active", "created_at", "updated_at"
) VALUES (
  'EGP', 'جنيه مصري', 'Egyptian Pound', 'ج.م', 'EGP',
  2, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
) ON CONFLICT ("code") DO NOTHING;

INSERT INTO "countries" (
  "code", "name_ar", "name_en", "currency_code", "default_locale",
  "supported_locales", "phone_country_code", "timezone", "address_schema",
  "enabled_payment_providers", "enabled_shipping_providers", "is_active",
  "created_at", "updated_at"
) VALUES (
  'EG', 'جمهورية مصر العربية', 'Egypt', 'EGP', 'ar-EG',
  '["ar-EG","en-EG"]'::jsonb, '+20', 'Africa/Cairo',
  '{"required":["recipient","phone","city","street"],"optional":["district","postalCode"]}'::jsonb,
  '["xpay","cod","bank_transfer"]'::jsonb, '["aramex"]'::jsonb, true,
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
) ON CONFLICT ("code") DO UPDATE SET
  "currency_code" = EXCLUDED."currency_code",
  "enabled_payment_providers" = EXCLUDED."enabled_payment_providers",
  "enabled_shipping_providers" = EXCLUDED."enabled_shipping_providers",
  "is_active" = true,
  "updated_at" = CURRENT_TIMESTAMP;

UPDATE "countries"
SET "enabled_payment_providers" = '["moyasar","tap","hyperpay","tabby","tamara","stcpay","apple_pay","cod","bank_transfer"]'::jsonb,
    "updated_at" = CURRENT_TIMESTAMP
WHERE "code" = 'SA';

INSERT INTO "tax_configurations" (
  "id", "country_code", "name_ar", "name_en", "tax_rate",
  "is_tax_inclusive", "is_default", "is_active", "created_at", "updated_at"
) VALUES (
  gen_random_uuid(), 'EG', 'ضريبة القيمة المضافة', 'Value Added Tax', 0.1400,
  true, true, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT DO NOTHING;
