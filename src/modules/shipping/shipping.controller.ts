import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ShippingStatus } from '@prisma/client';
import { IsArray, IsInt, IsEnum, IsOptional, IsString, IsUUID, Matches, Min } from 'class-validator';
import type { Request } from 'express';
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

class CarrierWebhookDto {
  @ApiPropertyOptional() @IsOptional() @IsString() trackingNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() orderNumber?: string;
  @ApiProperty({ example: 'OUT_FOR_DELIVERY' }) @IsString() status!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() location?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}

class ValidateAramexAddressDto {
  @ApiProperty({ example: 'EG' }) @IsString() countryCode!: string;
  @ApiProperty({ example: 'Cairo' }) @IsString() city!: string;
  @ApiProperty({ example: '12 Tahrir Street' }) @IsString() line1!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() line2?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() postcode?: string;
}

class SimulateCarrierStatusDto {
  @ApiProperty({ example: 'IN_TRANSIT' }) @IsString() status!: string;
  @ApiPropertyOptional({ example: 'aramex' }) @IsOptional() @IsString() carrierKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() location?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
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
  async getPublicConfig(@Query('countryCode') countryCode = 'SA') {
    const data = await this.shippingConfigService.getPublicConfig(countryCode);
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
      currencyCode: countryCode.toUpperCase() === 'EG' ? 'EGP' : 'SAR',
    });
    return { success: true, data };
  }

  @Get('location/cities')
  @ApiOperation({ summary: 'Fetch valid Aramex cities using the Location API WSDL' })
  async getAramexCities(
    @Query('countryCode') countryCode = 'SA',
    @Query('state') state = '',
    @Query('nameStartsWith') nameStartsWith = '',
  ) {
    const data = await this.shippingService.fetchAramexCities(
      countryCode,
      state,
      nameStartsWith,
    );
    return { success: true, data };
  }

  @Post('location/validate-address')
  @ApiOperation({ summary: 'Validate a destination address using the Aramex Location API WSDL' })
  async validateAramexAddress(@Body() dto: ValidateAramexAddressDto) {
    const data = await this.shippingService.validateAramexAddress(dto);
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

  @Post('webhooks/:carrierKey')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive shipping status updates directly from carrier webhook' })
  async carrierWebhook(
    @Param('carrierKey') carrierKey: string,
    @Body() dto: CarrierWebhookDto,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const data = await this.shippingService.handleCarrierWebhook({
      carrierKey,
      payload: dto,
      headers: req.headers,
      rawBody: req.rawBody,
    });
    return { success: true, data };
  }

  @Post('shipments/:id/sync')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Pull latest shipment status from carrier and sync into order (Admin)' })
  async syncShipment(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.shippingService.syncShipmentStatus(id, req.user!.sub);
    return { success: true, data };
  }

  @Post('orders/:orderId/aramex/create-shipment')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({
    summary: 'Create (or return existing) Aramex shipment & PDF waybill LabelURL for an order (Admin)',
  })
  async createAramexShipmentForOrder(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.shippingService.createManualShipment({
      orderId,
      carrierKey: 'aramex',
      providerKey: 'aramex',
      carrierName: 'Aramex',
      autoCreated: false,
      actorId: req.user!.sub,
    });
    return { success: true, data };
  }

  @Post('aramex/sync-all')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Pull latest tracking updates for all active Aramex shipments (Admin)' })
  async syncAllAramexShipments(@Req() req: AuthenticatedRequest) {
    const data = await this.shippingService.syncAllActiveAramexShipments(req.user!.sub);
    return { success: true, data };
  }

  @Post('orders/:orderId/simulate-status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('shipping.manage')
  @ApiOperation({ summary: 'Simulate receiving a status update from the shipping carrier for an order (Admin)' })
  async simulateCarrierStatus(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: SimulateCarrierStatusDto,
  ) {
    const data = await this.shippingService.simulateCarrierOrderStatus({
      orderId,
      status: dto.status,
      carrierKey: dto.carrierKey,
      location: dto.location,
      note: dto.note,
      actorId: req.user!.sub,
    });
    return { success: true, data };
  }
}
