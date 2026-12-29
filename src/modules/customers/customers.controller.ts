import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor, RequirePermissions } from '../../common/auth/permissions.decorator';
import { IsSaudiPhone } from '../../common/validators/saudi.validators';

class CreateAddressDto {
  @ApiProperty({ example: 'SA' }) @IsString() countryCode!: string;
  @ApiProperty() @IsString() recipient!: string;
  @ApiProperty({ example: '0501234567' }) @IsString() @IsSaudiPhone() phone!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() region?: string;
  @ApiProperty() @IsString() city!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() district?: string;
  @ApiProperty() @IsString() street!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() postalCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isDefault?: boolean;
}

class UpdateCustomerProfileDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) lastName?: string;
  @ApiPropertyOptional({ example: '0501234567' }) @IsOptional() @IsString() @IsSaudiPhone() phone?: string | null;
}

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'Get authenticated customer profile (never exposes passwordHash)' })
  async me(@Req() req: AuthenticatedRequest) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: req.user!.sub },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        status: true,
        createdAt: true,
        addresses: true,
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    return { success: true, data: customer };
  }

  @Patch('me')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'Update authenticated customer profile (safe fields only)' })
  async updateMe(@Req() req: AuthenticatedRequest, @Body() dto: UpdateCustomerProfileDto) {
    const updated = await this.prisma.customer.update({
      where: { id: req.user!.sub },
      data: {
        ...(dto.firstName !== undefined ? { firstName: dto.firstName.trim() } : {}),
        ...(dto.lastName !== undefined ? { lastName: dto.lastName.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone ? dto.phone.trim() : null } : {}),
      },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        addresses: true,
      },
    });
    return { success: true, data: updated };
  }

  @Get('me/orders')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'List orders owned strictly by the authenticated customer' })
  async myOrders(@Req() req: AuthenticatedRequest) {
    const orders = await this.prisma.order.findMany({
      where: { customerId: req.user!.sub },
      include: {
        items: true,
        shipments: { include: { trackingEvents: { orderBy: { occurredAt: 'desc' } } } },
        statusHistory: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { placedAt: 'desc' },
    });
    return {
      success: true,
      data: orders.map((order) => ({ ...order, timeline: order.statusHistory })),
    };
  }

  @Post('me/addresses')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'Add a shipping/billing address for current customer' })
  async addAddress(@Req() req: AuthenticatedRequest, @Body() dto: CreateAddressDto) {
    const address = await this.prisma.customerAddress.create({
      data: {
        customerId: req.user!.sub,
        ...dto,
      },
    });
    return { success: true, data: address };
  }

  @Get()
  @RequirePermissions('customers.read')
  @ApiOperation({ summary: 'List customers for authorized administrators' })
  async listAdmin() {
    const data = await this.prisma.customer.findMany({
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        status: true,
        createdAt: true,
        _count: { select: { orders: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { success: true, data };
  }

  @Get(':id')
  @RequirePermissions('customers.read')
  @ApiOperation({ summary: 'Get customer details with addresses and order history (Admin)' })
  async detailAdmin(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.prisma.customer.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        status: true,
        internalNotes: true,
        createdAt: true,
        addresses: true,
        orders: {
          orderBy: { placedAt: 'desc' },
          select: {
            id: true,
            orderNumber: true,
            orderStatus: true,
            paymentStatus: true,
            shippingStatus: true,
            grandTotal: true,
            currencyCode: true,
            placedAt: true,
          },
        },
      },
    });
    if (!data) throw new NotFoundException('Customer not found');
    return { success: true, data };
  }
}
