import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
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
import { PaymentGatewaysService } from './payment-gateways.service';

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
}

class UpdatePaymentGatewaysDto {
  @ApiProperty({ type: [PaymentGatewayUpdateItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PaymentGatewayUpdateItemDto)
  gateways!: PaymentGatewayUpdateItemDto[];
}

@ApiTags('Admin Payments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/payments')
export class AdminPaymentsController {
  constructor(private readonly paymentGatewaysService: PaymentGatewaysService) {}

  @Get('gateways')
  @RequirePermissions('payments.read')
  @ApiOperation({ summary: 'List all payment gateways and backend env configuration status (Admin)' })
  async listGateways() {
    const data = await this.paymentGatewaysService.listAdmin();
    return { success: true, data };
  }

  @Put('gateways')
  @RequirePermissions('payments.configure')
  @ApiOperation({ summary: 'Save payment gateway enablement, default, mode, and fees (Admin)' })
  async updateGateways(@Body() dto: UpdatePaymentGatewaysDto) {
    const data = await this.paymentGatewaysService.updateGateways(dto.gateways);
    return { success: true, data };
  }
}
