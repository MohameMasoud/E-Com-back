import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor } from '../../common/auth/permissions.decorator';
import { CryptoVaultService } from './crypto-vault.service';

@ApiTags('Admin Security')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/security')
export class AdminSecurityController {
  constructor(private readonly vault: CryptoVaultService) {}

  @Get('public-key')
  @RequireActor('ADMIN')
  @ApiOperation({
    summary: 'Return server RSA-OAEP-256 public key for encrypting provider credentials in browser',
  })
  getPublicKey() {
    return {
      success: true,
      data: this.vault.getPublicKey(),
    };
  }
}
