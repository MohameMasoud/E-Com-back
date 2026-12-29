import { Module, OnModuleInit } from '@nestjs/common';
import { AdminShippingController } from './admin-shipping.controller';
import { AramexShippingProvider } from './providers/carriers/aramex.provider';
import { DhlShippingProvider } from './providers/carriers/dhl.provider';
import { RedboxShippingProvider } from './providers/carriers/redbox.provider';
import { SmsaShippingProvider } from './providers/carriers/smsa.provider';
import { SplShippingProvider } from './providers/carriers/spl.provider';
import { ManualShippingProvider } from './providers/manual/manual-shipping.provider';
import { ShippingProviderRegistry } from './registry/shipping-provider.registry';
import { ShippingConfigService } from './shipping-config.service';
import { ShippingController } from './shipping.controller';
import { ShippingService } from './shipping.service';

/**
 * Independent Shipping Module.
 * Registers Manual + Aramex + SMSA + DHL + SPL + RedBox adapters in ShippingProviderRegistry.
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
    SmsaShippingProvider,
    DhlShippingProvider,
    SplShippingProvider,
    RedboxShippingProvider,
  ],
  exports: [ShippingService, ShippingConfigService],
})
export class ShippingModule implements OnModuleInit {
  constructor(
    private readonly registry: ShippingProviderRegistry,
    private readonly manualProvider: ManualShippingProvider,
    private readonly aramexProvider: AramexShippingProvider,
    private readonly smsaProvider: SmsaShippingProvider,
    private readonly dhlProvider: DhlShippingProvider,
    private readonly splProvider: SplShippingProvider,
    private readonly redboxProvider: RedboxShippingProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.manualProvider);
    this.registry.register(this.aramexProvider);
    this.registry.register(this.smsaProvider);
    this.registry.register(this.dhlProvider);
    this.registry.register(this.splProvider);
    this.registry.register(this.redboxProvider);
  }
}
