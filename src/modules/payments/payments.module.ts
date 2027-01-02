import { Module, OnModuleInit } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { ShippingModule } from '../shipping/shipping.module';
import { MoyasarAdapter } from './adapters/moyasar/moyasar.adapter';
import { MoyasarClient } from './adapters/moyasar/moyasar.client';
import { AdminPaymentsController } from './admin-payments.controller';
import { PaymentGatewaysService } from './payment-gateways.service';
import { XPayAdapter } from './adapters/xpay/xpay.adapter';
import { XPayClient } from './adapters/xpay/xpay.client';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentProviderRegistry } from './registry/payment-provider.registry';

/**
 * Fully isolated Payments Module.
 * Registers MoyasarAdapter & XPayAdapter internally; triggers automatic shipping after payment commit.
 */
@Module({
  imports: [InventoryModule, ShippingModule],
  controllers: [PaymentsController, AdminPaymentsController],
  providers: [
    PaymentsService,
    PaymentGatewaysService,
    PaymentProviderRegistry,
    MoyasarClient,
    MoyasarAdapter,
    XPayClient,
    XPayAdapter,
  ],
  exports: [PaymentsService, PaymentGatewaysService],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly moyasarAdapter: MoyasarAdapter,
    private readonly xpayAdapter: XPayAdapter,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.moyasarAdapter);
    this.registry.register(this.xpayAdapter);
  }
}
