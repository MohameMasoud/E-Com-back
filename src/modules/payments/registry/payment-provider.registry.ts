import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import type { PaymentProvider } from '../contracts/payment-provider.interface';

/**
 * Selects active payment providers strictly from country configuration + registered adapters.
 * Adapters are NEVER auto-enabled simply because their code exists.
 */
@Injectable()
export class PaymentProviderRegistry {
  private readonly providers = new Map<string, PaymentProvider>();

  constructor(private readonly prisma: PrismaService) {}

  register(provider: PaymentProvider): void {
    this.providers.set(provider.providerKey.toLowerCase(), provider);
  }

  getAdapter(providerKey: string): PaymentProvider {
    const adapter = this.providers.get(providerKey.toLowerCase());
    if (!adapter) {
      throw new ServiceUnavailableException(`Payment provider "${providerKey}" is not registered`);
    }
    return adapter;
  }

  async resolveForCountry(countryCode: string, requestedProviderKey?: string): Promise<PaymentProvider> {
    const country = await this.prisma.country.findUnique({
      where: { code: countryCode.toUpperCase() },
      select: { code: true, enabledPaymentProviders: true, isActive: true },
    });

    if (!country || !country.isActive) {
      throw new ServiceUnavailableException(`Country "${countryCode}" is not active`);
    }

    const enabledList = Array.isArray(country.enabledPaymentProviders)
      ? (country.enabledPaymentProviders as string[]).map((k) => k.toLowerCase())
      : [];

    if (enabledList.length === 0) {
      throw new ServiceUnavailableException('No payment providers are enabled for this country');
    }

    const selectedKey = requestedProviderKey?.toLowerCase() ?? enabledList[0];
    if (!enabledList.includes(selectedKey)) {
      throw new ServiceUnavailableException(
        `Payment provider "${selectedKey}" is not enabled for country ${country.code}`,
      );
    }

    const adapter = this.getAdapter(selectedKey);
    if (!adapter.isAvailableForCountry(country.code)) {
      throw new ServiceUnavailableException(
        `Payment provider "${selectedKey}" does not support country ${country.code}`,
      );
    }

    const configCheck = adapter.validateConfiguration();
    if (!configCheck.valid) {
      throw new ServiceUnavailableException(
        `Payment provider "${selectedKey}" is misconfigured`,
      );
    }

    return adapter;
  }
}
