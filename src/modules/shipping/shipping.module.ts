import { Module, OnModuleInit } from '@nestjs/common';
import { AdminShippingController } from './admin-shipping.controller';
import { AramexShippingProvider } from './providers/carriers/aramex.provider';
import { ManualShippingProvider } from './providers/manual/manual-shipping.provider';
import { ShippingProviderRegistry } from './registry/shipping-provider.registry';
import { ShippingConfigService } from './shipping-config.service';
import { ShippingController } from './shipping.controller';
import { ShippingService } from './shipping.service';

/**
 * Independent Shipping Module.
 * Registers Manual + Aramex adapters in ShippingProviderRegistry.
 * Zero dependency on PaymentsModule.
 */
@Module({
  controllers: [ShippingController, AdminShippingController],
  providers: [
    ShippingService,
    ShippingConfigService,
    ShippingProviderRegistry,
    ManualShippingProvider,
    AramexShippingProvider,
  ],
  exports: [ShippingService, ShippingConfigService],
})
export class ShippingModule implements OnModuleInit {
  constructor(
    private readonly registry: ShippingProviderRegistry,
    private readonly manualProvider: ManualShippingProvider,
    private readonly aramexProvider: AramexShippingProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.manualProvider);
    this.registry.register(this.aramexProvider);
  }
}
