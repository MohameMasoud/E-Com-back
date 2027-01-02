import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import type { EncryptedEnvelopeInput } from '../security/crypto-vault.service';
import { ShippingConfigService } from './shipping-config.service';

class ManualShippingConfigDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() labelAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() labelEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) flatRate?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) freeShippingThreshold?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMin?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMax?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() notes?: string;
}

class AramexSenderSettingsDto {
  @ApiPropertyOptional({ example: 'متجر العطور' }) @IsOptional() @IsString() name?: string;
  @ApiPropertyOptional({ example: 'Perfume Store LLC' }) @IsOptional() @IsString() company?: string;
  @ApiPropertyOptional({ example: '+966500000000' }) @IsOptional() @IsString() phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() phone2?: string;
  @ApiPropertyOptional({ example: 'shipping@store.com' })
  @IsOptional()
  @ValidateIf((_obj, value) => typeof value === 'string' && value.trim().length > 0)
  @IsEmail()
  email?: string;
  @ApiPropertyOptional({ example: 'SA' }) @IsOptional() @IsString() countryCode?: string;
  @ApiPropertyOptional({ example: 'Riyadh' }) @IsOptional() @IsString() state?: string;
  @ApiPropertyOptional({ example: 'Riyadh' }) @IsOptional() @IsString() city?: string;
  @ApiPropertyOptional({ example: 'King Fahd Road, Building 12' }) @IsOptional() @IsString() line1?: string;
  @ApiPropertyOptional({ example: 'District Al Olaya' }) @IsOptional() @IsString() line2?: string;
  @ApiPropertyOptional({ example: '12211' }) @IsOptional() @IsString() postcode?: string;
  @ApiPropertyOptional({ example: 'Main Warehouse Reception' }) @IsOptional() @IsString() pickupLocation?: string;
}

class AramexPackageSettingsDto {
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber() @Min(0) lengthCm?: number;
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber() @Min(0) widthCm?: number;
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber() @Min(0) heightCm?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @IsNumber() @Min(0) weightKg?: number;
  @ApiPropertyOptional({ example: 'Online store order' }) @IsOptional() @IsString() descriptionOfGoods?: string;
  @ApiPropertyOptional({ enum: ['AUTO', 'DOM', 'EXP'] })
  @IsOptional()
  @IsIn(['AUTO', 'DOM', 'EXP'])
  productGroup?: 'AUTO' | 'DOM' | 'EXP';
  @ApiPropertyOptional({ example: 'ONP' }) @IsOptional() @IsString() productType?: string;
}

class AramexAutomationSettingsDto {
  @ApiPropertyOptional({ example: true }) @IsOptional() @IsBoolean() autoCreateOnPaid?: boolean;
  @ApiPropertyOptional({ example: true }) @IsOptional() @IsBoolean() autoCreateOnConfirm?: boolean;
  @ApiPropertyOptional({ example: true }) @IsOptional() @IsBoolean() autoCreateOnCod?: boolean;
  @ApiPropertyOptional({ example: false }) @IsOptional() @IsBoolean() useLiveRates?: boolean;
}

class AramexSettingsDto {
  @ApiPropertyOptional({ type: AramexSenderSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AramexSenderSettingsDto)
  sender?: AramexSenderSettingsDto;

  @ApiPropertyOptional({ type: AramexPackageSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AramexPackageSettingsDto)
  package?: AramexPackageSettingsDto;

  @ApiPropertyOptional({ type: AramexAutomationSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AramexAutomationSettingsDto)
  automation?: AramexAutomationSettingsDto;
}

class CarrierConfigUpdateItemDto {
  @ApiProperty({ example: 'aramex' }) @IsString() key!: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isDefault?: boolean;
  @ApiPropertyOptional({ enum: ['test', 'live'] }) @IsOptional() @IsIn(['test', 'live']) mode?: 'test' | 'live';
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) flatRate?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) freeShippingThreshold?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMin?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMax?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() nameEn?: string;
}

class UpdateShippingConfigDto {
  @ApiPropertyOptional({ enum: ['manual', 'carrier', 'hybrid'] })
  @IsOptional()
  @IsIn(['manual', 'carrier', 'hybrid'])
  mode?: 'manual' | 'carrier' | 'hybrid';

  @ApiPropertyOptional({ type: ManualShippingConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ManualShippingConfigDto)
  manual?: ManualShippingConfigDto;

  @ApiPropertyOptional({ type: [CarrierConfigUpdateItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CarrierConfigUpdateItemDto)
  carriers?: CarrierConfigUpdateItemDto[];

  @ApiPropertyOptional({ type: AramexSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AramexSettingsDto)
  aramexSettings?: AramexSettingsDto;
}

class SaveCarrierCredentialsDto {
  @ApiProperty({
    description: 'RSA-OAEP-256 or hybrid RSA-OAEP-256 + AES-256-GCM encrypted carrier credentials envelope',
  })
  @IsDefined()
  encryptedEnvelope!: EncryptedEnvelopeInput | string;

  @ApiPropertyOptional({ enum: ['test', 'live'] })
  @IsOptional()
  @IsIn(['test', 'live'])
  mode?: 'test' | 'live';
}

@ApiTags('Admin Shipping')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/shipping')
export class AdminShippingController {
  constructor(private readonly shippingConfigService: ShippingConfigService) {}

  @Get('config')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Get shipping mode, manual settings, Aramex sender/automation settings, and all carriers with vault/validation status (Admin)' })
  async getConfig(@Query('countryCode') countryCode = 'SA') {
    const data = await this.shippingConfigService.getAdminConfig(countryCode);
    return { success: true, data };
  }

  @Get('countries')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'List active countries for shipping configuration (Admin)' })
  async listActiveCountries() {
    const data = await this.shippingConfigService.listActiveCountries();
    return { success: true, data };
  }

  @Put('config')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Update shipping mode, manual settings, Aramex settings, and carrier configurations (Admin)' })
  async updateConfig(
    @Body() dto: UpdateShippingConfigDto,
    @Query('countryCode') countryCode = 'SA',
  ) {
    const data = await this.shippingConfigService.updateConfig(dto, countryCode);
    return { success: true, data };
  }

  @Get('aramex/settings')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Get saved Aramex sender, package defaults, and automation settings (Admin)' })
  async getAramexSettings(@Query('countryCode') countryCode = 'SA') {
    const data = await this.shippingConfigService.getAramexSettings(countryCode);
    return { success: true, data };
  }

  @Put('aramex/settings')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Update Aramex sender, package defaults, and automation settings (Admin)' })
  async updateAramexSettings(
    @Body() dto: AramexSettingsDto,
    @Query('countryCode') countryCode = 'SA',
  ) {
    const data = await this.shippingConfigService.updateAramexSettings(dto, countryCode);
    return { success: true, data };
  }

  @Put('carriers/:key/credentials')
  @RequirePermissions('shipping.manage')
  @ApiOperation({
    summary: 'Store encrypted shipping carrier credentials in AES-256-GCM vault (never returns plaintext)',
  })
  async saveCarrierCredentials(
    @Param('key') key: string,
    @Body() dto: SaveCarrierCredentialsDto,
    @Query('countryCode') countryCode = 'SA',
  ) {
    const data = await this.shippingConfigService.saveCarrierCredentials(
      key,
      dto.encryptedEnvelope,
      dto.mode,
      countryCode,
    );
    return { success: true, data };
  }

  @Post('carriers/:key/validate')
  @RequirePermissions('shipping.manage')
  @ApiOperation({
    summary: 'Validate stored shipping carrier credentials, sender info, and live connectivity',
  })
  async validateCarrierCredentials(
    @Param('key') key: string,
    @Query('countryCode') countryCode = 'SA',
  ) {
    const data = await this.shippingConfigService.validateCarrierCredentials(key, countryCode);
    return { success: true, data };
  }
}
