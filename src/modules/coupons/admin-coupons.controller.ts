import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { CouponsService } from './coupons.service';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';

@ApiTags('Admin Coupons')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('settings.manage')
@Controller('admin/coupons')
export class AdminCouponsController {
  constructor(private readonly couponsService: CouponsService) {}

  @Get()
  @ApiOperation({ summary: 'List all coupons (Admin)' })
  async list() {
    const data = await this.couponsService.listAdmin();
    return { success: true, data };
  }

  @Post()
  @ApiOperation({ summary: 'Create a new coupon (Admin)' })
  async create(@Body() dto: CreateCouponDto) {
    const data = await this.couponsService.createAdmin(dto);
    return { success: true, data };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an existing coupon (Admin)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCouponDto) {
    const data = await this.couponsService.updateAdmin(id, dto);
    return { success: true, data };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an unused coupon (Admin)' })
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.couponsService.deleteAdmin(id);
    return { success: true, data };
  }
}
