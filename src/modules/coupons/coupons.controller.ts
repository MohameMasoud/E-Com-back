import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CouponsService } from './coupons.service';
import { ValidateCouponDto } from './dto/coupon.dto';

@ApiTags('Coupons')
@Controller('coupons')
export class CouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Get('active')
  @ApiOperation({ summary: 'List active storefront-visible coupons (public)' })
  async listActive() {
    const data = await this.couponsService.listActiveStorefront();
    return { success: true, data };
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Validate coupon code and compute server-authoritative discount' })
  async validate(@Body() dto: ValidateCouponDto) {
    const data = await this.couponsService.validatePublic(dto.code, dto.subtotalSar);
    return { success: true, data };
  }
}
