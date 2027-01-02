import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import type { EncryptedEnvelopeInput } from '../security/crypto-vault.service';
import { PaymentGatewaysService } from './payment-gateways.service';

class BankTransferDetailsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() bankNameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() bankNameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() accountHolder?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() iban?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() accountNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() instructionsAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() instructionsEn?: string;
}

class PaymentGatewayUpdateItemDto {
  @ApiProperty({ example: 'moyasar' })
  @IsString()
  key!: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @ApiPropertyOptional({ enum: ['test', 'live'] })
  @IsOptional()
  @IsIn(['test', 'live'])
  mode?: 'test' | 'live';

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  feeFixed?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  feePercent?: number;

  @ApiPropertyOptional() @IsOptional() @IsString() nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() nameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionEn?: string;
  @ApiPropertyOptional() @IsOptional() @ValidateNested() @Type(() => BankTransferDetailsDto) bankDetails?: BankTransferDetailsDto;
}

class UpdatePaymentGatewaysDto {
  @ApiProperty({ type: [PaymentGatewayUpdateItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PaymentGatewayUpdateItemDto)
  gateways!: PaymentGatewayUpdateItemDto[];
}

class UpdateCountryPaymentProvidersDto {
  @ApiProperty({ type: [String], example: ['xpay', 'cod'] })
  @IsArray()
  @IsString({ each: true })
  providerKeys!: string[];
}

class SaveEncryptedCredentialsDto {
  @ApiProperty({
    description: 'RSA-OAEP-256 or hybrid RSA-OAEP-256 + AES-256-GCM encrypted credentials envelope',
  })
  @IsDefined()
  encryptedEnvelope!: EncryptedEnvelopeInput | string;

  @ApiPropertyOptional({ enum: ['test', 'live'] })
  @IsOptional()
  @IsIn(['test', 'live'])
  mode?: 'test' | 'live';
}

@ApiTags('Admin Payments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/payments')
export class AdminPaymentsController {
  constructor(private readonly paymentGatewaysService: PaymentGatewaysService) {}

  @Get('gateways')
  @RequirePermissions('payments.read')
  @ApiOperation({ summary: 'List all payment gateways and backend vault/validation status (Admin)' })
  async listGateways() {
    const data = await this.paymentGatewaysService.listAdmin();
    return { success: true, data };
  }

  @Get('countries')
  @RequirePermissions('payments.read')
  @ApiOperation({ summary: 'List active countries and their enabled payment providers (Admin)' })
  async listActiveCountries() {
    const data = await this.paymentGatewaysService.listActiveCountries();
    return { success: true, data };
  }

  @Put('countries/:countryCode/providers')
  @RequirePermissions('payments.configure')
  @ApiOperation({ summary: 'Set payment providers visible in an active country (Admin)' })
  async updateCountryProviders(
    @Param('countryCode') countryCode: string,
    @Body() dto: UpdateCountryPaymentProvidersDto,
  ) {
    const data = await this.paymentGatewaysService.updateCountryProviders(
      countryCode,
      dto.providerKeys,
    );
    return { success: true, data };
  }

  @Put('gateways')
  @RequirePermissions('payments.configure')
  @ApiOperation({ summary: 'Save payment gateway enablement, default, mode, and fees (Admin)' })
  async updateGateways(@Body() dto: UpdatePaymentGatewaysDto) {
    const data = await this.paymentGatewaysService.updateGateways(dto.gateways);
    return { success: true, data };
  }

  @Put('gateways/:key/credentials')
  @RequirePermissions('payments.configure')
  @ApiOperation({
    summary: 'Store encrypted payment gateway credentials in AES-256-GCM vault (never returns plaintext)',
  })
  async saveCredentials(
    @Param('key') key: string,
    @Body() dto: SaveEncryptedCredentialsDto,
  ) {
    const data = await this.paymentGatewaysService.saveGatewayCredentials(
      key,
      dto.encryptedEnvelope,
      dto.mode,
    );
    return { success: true, data };
  }

  @Post('gateways/:key/validate')
  @RequirePermissions('payments.configure')
  @ApiOperation({
    summary: 'Validate stored payment gateway credentials and test/live mode match against provider',
  })
  async validateCredentials(@Param('key') key: string) {
    const data = await this.paymentGatewaysService.validateGatewayCredentials(key);
    return { success: true, data };
  }
}
