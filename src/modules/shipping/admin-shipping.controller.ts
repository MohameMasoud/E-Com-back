import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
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

@ApiTags('Admin Shipping')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/shipping')
export class AdminShippingController {
  constructor(private readonly shippingConfigService: ShippingConfigService) {}

  @Get('config')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Get shipping mode, manual settings, and all carriers with .env status (Admin)' })
  async getConfig() {
    const data = await this.shippingConfigService.getAdminConfig();
    return { success: true, data };
  }

  @Put('config')
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Update shipping mode, manual settings, and carrier configurations (Admin)' })
  async updateConfig(@Body() dto: UpdateShippingConfigDto) {
    const data = await this.shippingConfigService.updateConfig(dto);
    return { success: true, data };
  }
}
