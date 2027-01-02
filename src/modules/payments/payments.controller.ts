import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUrl, IsUUID, Matches, MinLength } from 'class-validator';
import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { PaymentGatewaysService } from './payment-gateways.service';
import { PaymentsService } from './payments.service';

class InitializePaymentDto {
  @ApiProperty() @IsUUID() orderId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(32) guestPaymentToken?: string;
  @ApiProperty() @IsString() @MinLength(8) idempotencyKey!: string;
  @ApiProperty() @IsUrl() callbackUrl!: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl() successUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl() backUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() providerKey?: string;
}

class VerifyPaymentDto {
  @ApiProperty() @IsString() externalPaymentId!: string;
}

class CreateRefundDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(8) idempotencyKey?: string;
  @ApiPropertyOptional({ example: '50.00' })
  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/)
  amountDecimal?: string;
  @ApiPropertyOptional({ example: '50.00' })
  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/)
  amount?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() reason?: string;
}

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentsService: PaymentsService,
    private readonly paymentGatewaysService: PaymentGatewaysService,
  ) {}

  @Get('gateways')
  @ApiOperation({ summary: 'List enabled payment gateways for storefront (no secrets)' })
  async listPublicGateways(@Query('countryCode') countryCode = 'SA') {
    const data = await this.paymentGatewaysService.listPublic(countryCode);
    return { success: true, data };
  }

  @Post('initialize')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @ApiOperation({ summary: 'Initialize payment session via configured country payment provider' })
  async initialize(@Req() req: AuthenticatedRequest, @Body() dto: InitializePaymentDto) {
    const data = await this.paymentsService.initializeForOrder({
      orderId: dto.orderId,
      actorId: req.user?.actorType === 'CUSTOMER' ? req.user.sub : undefined,
      guestPaymentToken: dto.guestPaymentToken,
      idempotencyKey: dto.idempotencyKey,
      callbackUrl: dto.callbackUrl,
      successUrl: dto.successUrl,
      backUrl: dto.backUrl,
      providerKey: dto.providerKey,
    });
    return { success: true, data };
  }

  @Post(':paymentId/verify')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiOperation({ summary: 'Verify payment status directly with payment provider server-side' })
  async verify(
    @Req() req: AuthenticatedRequest,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: VerifyPaymentDto,
  ) {
    const isAdmin =
      req.user!.actorType === 'ADMIN' && req.user!.permissions.includes('payments.read');
    const data = await this.paymentsService.verifyExternalPayment(
      paymentId,
      dto.externalPaymentId,
      { actorId: req.user!.sub, isAdmin },
    );
    return { success: true, data };
  }

  @Post('webhooks/:providerKey')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive and verify asynchronous provider webhook' })
  async webhook(
    @Param('providerKey') providerKey: string,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Req() req: RawBodyRequest<Request>,
  ) {
    if (!req.rawBody) {
      throw new BadRequestException('Raw request body is required for webhook verification');
    }
    const result = await this.paymentsService.handleWebhook(providerKey, headers, req.rawBody);
    return { success: true, data: result };
  }

  @Get('admin')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('payments.read')
  @ApiOperation({ summary: 'List payments and safe attempts (Admin)' })
  async listAdmin() {
    const data = await this.prisma.payment.findMany({
      include: { attempts: { orderBy: { createdAt: 'desc' } }, refunds: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { success: true, data };
  }

  @Post(':paymentId/refunds')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('refunds.create')
  @ApiOperation({ summary: 'Process a full or partial refund (Admin)' })
  async refund(
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: CreateRefundDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.paymentsService.createRefund({
      paymentId,
      amountDecimal: dto.amountDecimal ?? dto.amount,
      reason: dto.reason,
      idempotencyKey: dto.idempotencyKey ?? `refund-${randomUUID()}`,
      actorId: req.user!.sub,
    });
    return { success: true, data };
  }
}
