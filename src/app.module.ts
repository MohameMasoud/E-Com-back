import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env.validation';
import { PrismaModule } from './database/prisma.module';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { RolesPermissionsModule } from './modules/roles-permissions/roles-permissions.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { ProductsModule } from './modules/products/products.module';
import { CustomersModule } from './modules/customers/customers.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { CartModule } from './modules/cart/cart.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { MediaModule } from './modules/media/media.module';
import { SecurityModule } from './modules/security/security.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { StorefrontModule } from './modules/storefront/storefront.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';

/**
 * Modular Monolith root module.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 120,
      },
    ]),
    PrismaModule,
    SecurityModule,
    HealthModule,
    AuthModule,
    RolesPermissionsModule,
    CategoriesModule,
    ProductsModule,
    MediaModule,
    CustomersModule,
    InventoryModule,
    CartModule,
    OrdersModule,
    PaymentsModule,
    ShippingModule,
    CouponsModule,
    StorefrontModule,
    AnalyticsModule,
  ],
})
export class AppModule {}
