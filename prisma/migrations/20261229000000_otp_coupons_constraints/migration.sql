-- Migration: OTP challenges, Admin 2FA fields, Coupon storefront fields, and PostgreSQL CHECK/UNIQUE constraints
-- Safe and idempotent for existing PostgreSQL databases created via Prisma db push or prior migrations.

-- 1. AdminUser 2FA columns
ALTER TABLE "admin_users"
  ADD COLUMN IF NOT EXISTS "phone" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "two_factor_channel" VARCHAR(16) NOT NULL DEFAULT 'email';

CREATE UNIQUE INDEX IF NOT EXISTS "admin_users_phone_key" ON "admin_users"("phone");

-- 2. Coupon storefront / label columns
ALTER TABLE "coupons"
  ADD COLUMN IF NOT EXISTS "label_ar" VARCHAR(160) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "label_en" VARCHAR(160) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "show_in_storefront" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "coupons_is_active_show_in_storefront_idx"
  ON "coupons"("is_active", "show_in_storefront");

-- 3. OTP Challenges table
CREATE TABLE IF NOT EXISTS "otp_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actor_type" VARCHAR(16) NOT NULL,
  "channel" VARCHAR(16) NOT NULL,
  "identifier" VARCHAR(191) NOT NULL,
  "customer_id" UUID,
  "admin_user_id" UUID,
  "code_hash" VARCHAR(255) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 5,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "resend_available_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "otp_challenges_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "otp_challenges_admin_user_id_fkey" FOREIGN KEY ("admin_user_id") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "otp_challenges_actor_type_channel_identifier_created_at_idx"
  ON "otp_challenges"("actor_type", "channel", "identifier", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "otp_challenges_expires_at_idx"
  ON "otp_challenges"("expires_at");

-- 4. UNIQUE indexes (idempotent safeguards matching Prisma @unique)
CREATE UNIQUE INDEX IF NOT EXISTS "products_sku_key" ON "products"("sku");
CREATE UNIQUE INDEX IF NOT EXISTS "products_slug_key" ON "products"("slug");
CREATE UNIQUE INDEX IF NOT EXISTS "orders_order_number_key" ON "orders"("order_number");
CREATE UNIQUE INDEX IF NOT EXISTS "coupons_code_key" ON "coupons"("code");

-- 5. PostgreSQL CHECK constraints
-- Note: In this schema, stock quantity lives in "inventory"."on_hand_qty" (reserved in "reserved_qty")
-- and order shipping fee lives in "orders"."shipping_total".
DO $$
BEGIN
  -- products
  ALTER TABLE "products"
    ADD CONSTRAINT "chk_products_regular_price_positive" CHECK ("regular_price" > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "products"
    ADD CONSTRAINT "chk_products_sale_price_lt_regular" CHECK ("sale_price" IS NULL OR ("sale_price" >= 0 AND "sale_price" < "regular_price"));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- inventory (stock_qty equivalent)
DO $$
BEGIN
  ALTER TABLE "inventory"
    ADD CONSTRAINT "chk_inventory_on_hand_non_negative" CHECK ("on_hand_qty" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "inventory"
    ADD CONSTRAINT "chk_inventory_reserved_non_negative" CHECK ("reserved_qty" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- orders
DO $$
BEGIN
  ALTER TABLE "orders"
    ADD CONSTRAINT "chk_orders_grand_total_non_negative" CHECK ("grand_total" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "orders"
    ADD CONSTRAINT "chk_orders_shipping_total_non_negative" CHECK ("shipping_total" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- coupons
DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_value_positive" CHECK ("value" > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_min_order_non_negative" CHECK ("min_order_amount" IS NULL OR "min_order_amount" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_used_count_non_negative" CHECK ("used_count" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_usage_limit_positive" CHECK ("usage_limit" IS NULL OR "usage_limit" > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_percentage_max_100" CHECK ("type" <> 'PERCENTAGE'::"CouponType" OR "value" <= 100);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "coupons"
    ADD CONSTRAINT "chk_coupons_date_range" CHECK ("expires_at" IS NULL OR "starts_at" IS NULL OR "expires_at" > "starts_at");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- otp_challenges
DO $$
BEGIN
  ALTER TABLE "otp_challenges"
    ADD CONSTRAINT "chk_otp_expires_after_created" CHECK ("expires_at" > "created_at");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "otp_challenges"
    ADD CONSTRAINT "chk_otp_attempts_bounds" CHECK ("attempts" >= 0 AND "attempts" <= 10);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
