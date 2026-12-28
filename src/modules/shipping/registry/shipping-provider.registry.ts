import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ShippingProvider } from '../contracts/shipping-provider.interface';

/**
 * Registry holding registered shipping providers (manual + future automated adapters).
 * Strictly decoupled from PaymentProviderRegistry.
 */
@Injectable()
export class ShippingProviderRegistry {
  private readonly providers = new Map<string, ShippingProvider>();

  register(provider: ShippingProvider): void {
    this.providers.set(provider.providerKey.toLowerCase(), provider);
  }

  getAdapter(providerKey: string): ShippingProvider {
    const provider = this.providers.get(providerKey.toLowerCase());
    if (!provider) {
      throw new ServiceUnavailableException(`Shipping provider "${providerKey}" is not registered`);
    }
    return provider;
  }

  listAll(): ShippingProvider[] {
    return Array.from(this.providers.values());
  }
}
