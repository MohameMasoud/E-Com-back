import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsObject, IsOptional, IsString } from 'class-validator';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor, RequirePermissions } from '../../common/auth/permissions.decorator';
import { OrdersService } from './orders.service';

class CreateOrderDto {
  @ApiProperty({ example: { recipient: 'Tariq', phone: '+966500000000', city: 'Riyadh', street: 'King Fahd Rd' } })
  @IsObject()
  shippingAddress!: Record<string, string>;

  @ApiPropertyOptional() @IsOptional() @IsString() customerNote?: string;
}

class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus }) @IsEnum(OrderStatus) status!: OrderStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}

@ApiTags('Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
  ) {}

  @Post()
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'Create order from cart with atomic stock reservation & snapshot' })
  async create(@Req() req: AuthenticatedRequest, @Body() dto: CreateOrderDto) {
    const data = await this.ordersService.createOrderFromCart(
      req.user!.sub,
      dto.shippingAddress,
      dto.customerNote,
    );
    return { success: true, data };
  }

  @Get('my')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'List orders belonging to authenticated customer' })
  async listMine(@Req() req: AuthenticatedRequest) {
    const data = await this.prisma.order.findMany({
      where: { customerId: req.user!.sub },
      include: { items: true },
      orderBy: { placedAt: 'desc' },
    });
    return { success: true, data };
  }

  @Get('admin')
  @RequirePermissions('orders.read')
  @ApiOperation({ summary: 'List all store orders (Admin)' })
  async listAdmin() {
    const data = await this.prisma.order.findMany({
      include: { items: true, statusHistory: { orderBy: { createdAt: 'desc' } } },
      orderBy: { placedAt: 'desc' },
      take: 100,
    });
    return { success: true, data };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get single order detail (owner customer or authorized admin)' })
  async detail(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const isAdmin = req.user!.actorType === 'ADMIN' && req.user!.permissions.includes('orders.read');
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: true, statusHistory: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order || (!isAdmin && order.customerId !== req.user!.sub)) {
      throw new NotFoundException('Order not found');
    }
    return { success: true, data: order };
  }

  @Patch(':id/status')
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Transition order status with audit history (Admin)' })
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
