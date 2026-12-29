import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ShippingStatus } from '@prisma/client';
import { IsArray, IsInt, IsEnum, IsOptional, IsString, IsUUID, Matches, Min } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { ShippingConfigService } from './shipping-config.service';
import { ShippingService } from './shipping.service';

const DECIMAL_MONEY = /^\d+(\.\d{1,2})?$/;

class CreateShippingZoneDto {
  @ApiProperty({ example: 'SA' }) @IsString() countryCode!: string;
  @ApiProperty({ example: 'المنطقة الوسطى' }) @IsString() nameAr!: string;
  @ApiProperty({ example: 'Central Region' }) @IsString() nameEn!: string;
  @ApiProperty({ example: ['Riyadh', 'Al-Kharj'] }) @IsArray() @IsString({ each: true }) regions!: string[];
}

class CreateShippingMethodDto {
  @ApiProperty({ example: 'manual_standard' }) @IsString() code!: string;
  @ApiProperty({ example: 'شحن قياسي' }) @IsString() nameAr!: string;
  @ApiProperty({ example: 'Standard Shipping' }) @IsString() nameEn!: string;
}

class UpsertShippingRateDto {
  @ApiProperty() @IsUUID() zoneId!: string;
  @ApiProperty() @IsUUID() methodId!: string;
  @ApiProperty({ example: '25.00' }) @IsString() @Matches(DECIMAL_MONEY) flatRate!: string;
  @ApiPropertyOptional({ example: '300.00' }) @IsOptional() @IsString() @Matches(DECIMAL_MONEY) freeShippingThreshold?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMin?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) estimatedDaysMax?: number;
}

class CreateShipmentDto {
  @ApiProperty() @IsUUID() orderId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() methodId?: string;
  @ApiPropertyOptional({ example: 'aramex' }) @IsOptional() @IsString() carrierKey?: string;
  @ApiPropertyOptional({ example: 'aramex' }) @IsOptional() @IsString() providerKey?: string;
  @ApiProperty({ example: 'SMSA' }) @IsString() carrierName!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() trackingNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() deliveryNotes?: string;
}

class UpdateShipmentStatusDto {
  @ApiProperty({ enum: ShippingStatus }) @IsEnum(ShippingStatus) status!: ShippingStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() location?: string;
  @ApiProperty() @IsString() description!: string;
}

@ApiTags('Shipping')
@Controller('shipping')
export class ShippingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shippingService: ShippingService,
    private readonly shippingConfigService: ShippingConfigService,
  ) {}

  @Get('config')
  @ApiOperation({ summary: 'Get active shipping mode, manual settings, and enabled carriers for storefront' })
  async getPublicConfig() {
    const data = await this.shippingConfigService.getPublicConfig();
    return { success: true, data };
  }

  @Get('rates')
  @ApiOperation({ summary: 'Calculate available shipping rates for country/city/subtotal' })
  async getRates(
    @Query('countryCode') countryCode = 'SA',
    @Query('city') city = 'Riyadh',
    @Query('region') region?: string,
    @Query('subtotal') subtotal = '0.00',
  ) {
    const data = await this.shippingService.calculateRates({
      countryCode,
      city,
      region,
      orderSubtotalDecimal: subtotal,
      currencyCode: 'SAR',
    });
    return { success: true, data };
  }

  @Get('track/:trackingNumber')
  @ApiOperation({ summary: 'Track a shipment by tracking number' })
  async track(@Param('trackingNumber') trackingNumber: string) {
    const data = await this.shippingService.trackByNumber(trackingNumber);
    return { success: true, data };
  }

  @Post('zones')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Create a shipping zone (Admin)' })
  async createZone(@Body() dto: CreateShippingZoneDto) {
    const data = await this.prisma.shippingZone.create({
      data: {
        countryCode: dto.countryCode.toUpperCase(),
        nameAr: dto.nameAr,
        nameEn: dto.nameEn,
        regions: dto.regions,
      },
    });
    return { success: true, data };
  }

  @Post('methods')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Create a manual shipping method (Admin)' })
  async createMethod(@Body() dto: CreateShippingMethodDto) {
    const data = await this.prisma.shippingMethod.create({
      data: { code: dto.code, mode: 'MANUAL', providerKey: 'manual', nameAr: dto.nameAr, nameEn: dto.nameEn },
    });
    return { success: true, data };
  }

  @Post('rates')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Create or update shipping rate for zone + method (Admin)' })
  async upsertRate(@Body() dto: UpsertShippingRateDto) {
    const data = await this.shippingService.createRate(dto);
    return { success: true, data };
  }

  @Post('shipments')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Create manual shipment and assign tracking number (Admin)' })
  async createShipment(@Req() req: AuthenticatedRequest, @Body() dto: CreateShipmentDto) {
    const data = await this.shippingService.createManualShipment({
      ...dto,
      actorId: req.user!.sub,
    });
    return { success: true, data };
  }

  @Patch('shipments/:id/status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Update shipment status & append tracking event (Admin)' })
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateShipmentStatusDto,
  ) {
    const data = await this.shippingService.updateShipmentStatus({
      shipmentId: id,
      nextStatus: dto.status,
      location: dto.location,
      description: dto.description,
      actorId: req.user!.sub,
    });
    return { success: true, data };
  }
}
