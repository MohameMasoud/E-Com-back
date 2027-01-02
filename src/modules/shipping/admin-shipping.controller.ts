import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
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
  @ApiOperation({ summary: 'Get shipping mode, manual settings, and all carriers with vault/validation status (Admin)' })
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
  @ApiOperation({ summary: 'Update shipping mode, manual settings, and carrier configurations (Admin)' })
  async updateConfig(
    @Body() dto: UpdateShippingConfigDto,
    @Query('countryCode') countryCode = 'SA',
  ) {
    const data = await this.shippingConfigService.updateConfig(dto, countryCode);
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
  ) {
    const data = await this.shippingConfigService.saveCarrierCredentials(
      key,
      dto.encryptedEnvelope,
      dto.mode,
    );
    return { success: true, data };
  }

  @Post('carriers/:key/validate')
  @RequirePermissions('shipping.manage')
  @ApiOperation({
    summary: 'Validate stored shipping carrier credentials and mode match',
  })
  async validateCarrierCredentials(@Param('key') key: string) {
    const data = await this.shippingConfigService.validateCarrierCredentials(key);
    return { success: true, data };
  }
}
