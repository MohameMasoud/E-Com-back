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
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) fullName?: string;
  @ApiPropertyOptional({ example: '0501234567' }) @IsOptional() @IsString() @IsSaudiPhone() phone?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() address?: string;
}

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService) {}

  private formatProfile(customer: {
    id: string;
    email: string;
    phone: string | null;
    firstName: string;
    lastName: string;
    status: string;
    createdAt: Date;
    updatedAt?: Date;
    addresses: Array<{ city: string; street: string; isDefault: boolean; createdAt: Date }>;
  }) {
    const primary =
      customer.addresses.find((a) => a.isDefault) ?? customer.addresses[0] ?? null;
    return {
      ...customer,
      fullName: `${customer.firstName} ${customer.lastName}`.trim(),
      city: primary?.city ?? '',
      address: primary?.street ?? '',
    };
  }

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
        addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    return { success: true, data: this.formatProfile(customer) };
  }

  @Patch('me')
  @RequireActor('CUSTOMER')
  @ApiOperation({ summary: 'Update authenticated customer profile (safe fields only)' })
  async updateMe(@Req() req: AuthenticatedRequest, @Body() dto: UpdateCustomerProfileDto) {
    const fullParts = (dto.fullName ?? '').trim().split(/\s+/).filter(Boolean);
    const nextFirstName =
      dto.firstName !== undefined
        ? dto.firstName.trim()
        : fullParts.length > 0
          ? fullParts[0]
          : undefined;
    const nextLastName =
      dto.lastName !== undefined
        ? dto.lastName.trim()
        : fullParts.length > 0
          ? fullParts.slice(1).join(' ')
          : undefined;

    const updated = await this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.update({
        where: { id: req.user!.sub },
        data: {
          ...(nextFirstName !== undefined ? { firstName: nextFirstName } : {}),
          ...(nextLastName !== undefined ? { lastName: nextLastName } : {}),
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
          addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] },
        },
      });

      if (dto.city !== undefined || dto.address !== undefined) {
        const defaultAddr =
          customer.addresses.find((a) => a.isDefault) ?? customer.addresses[0] ?? null;
        if (defaultAddr) {
          await tx.customerAddress.update({
            where: { id: defaultAddr.id },
            data: {
              ...(dto.city !== undefined ? { city: dto.city.trim() || defaultAddr.city } : {}),
              ...(dto.address !== undefined
                ? { street: dto.address.trim() || defaultAddr.street }
                : {}),
              ...(dto.phone ? { phone: dto.phone.trim() } : {}),
            },
          });
        } else {
          await tx.customerAddress.create({
            data: {
              customerId: customer.id,
              countryCode: 'SA',
              recipient: `${customer.firstName} ${customer.lastName}`.trim(),
              phone: customer.phone ?? '0500000000',
              city: dto.city?.trim() || 'الرياض',
              street: dto.address?.trim() || '—',
              isDefault: true,
            },
          });
        }
        return tx.customer.findUniqueOrThrow({
          where: { id: customer.id },
          select: {
            id: true,
            email: true,
            phone: true,
            firstName: true,
            lastName: true,
            status: true,
            createdAt: true,
            updatedAt: true,
            addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] },
          },
        });
      }

      return customer;
    });

    return { success: true, data: this.formatProfile(updated) };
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
