import { Module, OnModuleInit } from '@nestjs/common';
import { ManualShippingProvider } from './providers/manual/manual-shipping.provider';
import { ShippingProviderRegistry } from './registry/shipping-provider.registry';
import { ShippingController } from './shipping.controller';
import { ShippingService } from './shipping.service';

/**
 * Independent Shipping Module.
 * Registers ManualShippingProvider for v1; zero dependency on PaymentsModule.
 */
@Module({
  controllers: [ShippingController],
  providers: [ShippingService, ShippingProviderRegistry, ManualShippingProvider],
  exports: [ShippingService],
})
export class ShippingModule implements OnModuleInit {
  constructor(
    private readonly registry: ShippingProviderRegistry,
    private readonly manualProvider: ManualShippingProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.manualProvider);
  }
}
