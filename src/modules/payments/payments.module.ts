import { Module, OnModuleInit } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { MoyasarAdapter } from './adapters/moyasar/moyasar.adapter';
import { MoyasarClient } from './adapters/moyasar/moyasar.client';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentProviderRegistry } from './registry/payment-provider.registry';

/**
 * Fully isolated Payments Module.
 * Registers MoyasarAdapter internally; exports only PaymentsService to other modules.
 */
@Module({
  imports: [InventoryModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentProviderRegistry, MoyasarClient, MoyasarAdapter],
  exports: [PaymentsService],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly moyasarAdapter: MoyasarAdapter,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.moyasarAdapter);
  }
}
