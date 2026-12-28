import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor, RequirePermissions } from '../../common/auth/permissions.decorator';

class CreateAddressDto {
  @ApiProperty({ example: 'SA' }) @IsString() countryCode!: string;
  @ApiProperty() @IsString() recipient!: string;
  @ApiProperty({ example: '+966500000000' }) @IsString() phone!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() region?: string;
  @ApiProperty() @IsString() city!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() district?: string;
  @ApiProperty() @IsString() street!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() postalCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isDefault?: boolean;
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
