import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor, RequirePermissions } from '../../common/auth/permissions.decorator';
import { OrdersService } from './orders.service';

class OrderLineItemInputDto {
  @ApiProperty({ example: 'OUD-001' }) @IsString() sku!: string;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) qty!: number;
}

class CreateOrderDto {
  // Storefront direct checkout fields
  @ApiPropertyOptional({ example: 'أحمد العتيبي' }) @IsOptional() @IsString() customerName?: string;
  @ApiPropertyOptional({ example: 'ahmed@example.com' }) @IsOptional() @IsEmail() customerEmail?: string;
  @ApiPropertyOptional({ example: '+966500000000' }) @IsOptional() @IsString() customerPhone?: string;
  @ApiPropertyOptional({ example: 'Riyadh' }) @IsOptional() @IsString() city?: string;
  @ApiPropertyOptional({ example: 'King Fahd Rd, Bldg 12' }) @IsOptional() @IsString() address?: string;
  @ApiPropertyOptional({ example: 'cod' }) @IsOptional() @IsString() paymentMethodKey?: string;
  @ApiPropertyOptional({ enum: ['manual', 'carrier'] })
  @IsOptional()
  @IsIn(['manual', 'carrier'])
  shippingMode?: 'manual' | 'carrier';
  @ApiPropertyOptional({ example: 'aramex' }) @IsOptional() @IsString() carrierKey?: string;
  @ApiPropertyOptional({ example: 'WELCOME10' }) @IsOptional() @IsString() promoCode?: string;
  @ApiPropertyOptional({ type: [OrderLineItemInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderLineItemInputDto)
  items?: OrderLineItemInputDto[];

  // Legacy cart-based checkout field
  @ApiPropertyOptional({ example: { recipient: 'Tariq', phone: '+966500000000', city: 'Riyadh', street: 'King Fahd Rd' } })
  @IsOptional()
  @IsObject()
  shippingAddress?: Record<string, string>;

  @ApiPropertyOptional() @IsOptional() @IsString() customerNote?: string;
}

class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus }) @IsEnum(OrderStatus) status!: OrderStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
  ) {}

  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Create order from storefront payload or authenticated customer cart' })
  async create(@Req() req: AuthenticatedRequest, @Body() dto: CreateOrderDto) {
    if (dto.items?.length) {
      if (
        !dto.customerName?.trim() ||
        !dto.customerEmail?.trim() ||
        !dto.customerPhone?.trim() ||
        !dto.city?.trim() ||
        !dto.address?.trim() ||
        !dto.paymentMethodKey?.trim() ||
        !dto.shippingMode
      ) {
        throw new BadRequestException(
          'customerName, customerEmail, customerPhone, city, address, paymentMethodKey, and shippingMode are required',
        );
      }

      const data = await this.ordersService.createDirectOrder({
        customerName: dto.customerName,
        customerEmail: dto.customerEmail,
        customerPhone: dto.customerPhone,
        city: dto.city,
        address: dto.address,
        paymentMethodKey: dto.paymentMethodKey,
        shippingMode: dto.shippingMode,
        carrierKey: dto.carrierKey,
        promoCode: dto.promoCode,
        customerNote: dto.customerNote,
        items: dto.items,
        customerId: req.user?.actorType === 'CUSTOMER' ? req.user.sub : null,
      });
      return { success: true, data };
    }

    if (req.user?.actorType !== 'CUSTOMER') {
      throw new BadRequestException(
        'Provide items[] with customer checkout fields, or authenticate as a customer to checkout from cart',
      );
    }

    if (!dto.shippingAddress) {
      throw new BadRequestException('shippingAddress is required for cart checkout');
    }

    const data = await this.ordersService.createOrderFromCart(
      req.user.sub,
      dto.shippingAddress,
      dto.customerNote,
    );
    return { success: true, data };
  }

  @Get('track/:orderNumber')
  @ApiOperation({ summary: 'Public buyer order tracking by orderNumber with full timeline' })
  async trackByOrderNumber(@Param('orderNumber') orderNumber: string) {
    const data = await this.ordersService.trackOrderByNumber(orderNumber);
    return { success: true, data };
  }

  @Get('my')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'List orders belonging to authenticated customer' })
  async listMine(@Req() req: AuthenticatedRequest) {
    const data = await this.prisma.order.findMany({
      where: { customerId: req.user!.sub },
      include: { items: true, shipments: true, statusHistory: { orderBy: { createdAt: 'desc' } } },
      orderBy: { placedAt: 'desc' },
    });
    return {
      success: true,
      data: data.map((order) => ({ ...order, timeline: order.statusHistory })),
    };
  }

  @Get('admin')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('orders.read')
  @ApiOperation({ summary: 'List all store orders (Admin)' })
  async listAdmin() {
    const data = await this.prisma.order.findMany({
      include: {
        items: true,
        shipments: { include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } } },
        payments: { include: { refunds: true } },
        statusHistory: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { placedAt: 'desc' },
      take: 100,
    });
    return {
      success: true,
      data: data.map((order) => ({ ...order, timeline: order.statusHistory })),
    };
  }

  @Get(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiOperation({ summary: 'Get single order detail (owner customer or authorized admin)' })
  async detail(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const isAdmin = req.user!.actorType === 'ADMIN' && req.user!.permissions.includes('orders.read');
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        shipments: { include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } } },
        payments: { include: { refunds: true } },
        statusHistory: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!order || (!isAdmin && order.customerId !== req.user!.sub)) {
      throw new NotFoundException('Order not found');
    }
    return { success: true, data: { ...order, timeline: order.statusHistory } };
  }

  @Patch(':id/status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Transition order status with audit history note (Admin)' })
  async transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrderStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.ordersService.transitionOrderStatus(
      id,
      dto.status,
      req.user!.sub,
      dto.note,
    );
    return { success: true, data };
  }
}
