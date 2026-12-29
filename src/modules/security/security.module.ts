import { Global, Module } from '@nestjs/common';
import { AdminSecurityController } from './admin-security.controller';
import { CryptoVaultService } from './crypto-vault.service';

@Global()
@Module({
  controllers: [AdminSecurityController],
  providers: [CryptoVaultService],
  exports: [CryptoVaultService],
})
export class SecurityModule {}
