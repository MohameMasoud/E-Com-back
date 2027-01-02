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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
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
  MaxLength,
  Min,
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
  ValidateNested,
} from 'class-validator';
import { PaymentStatus, ShippingStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { memoryStorage } from 'multer';
import * as path from 'path';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor, RequirePermissions } from '../../common/auth/permissions.decorator';
import {
  OrdersService,
  ORDER_LIFECYCLE_STATUSES,
  resolveOrderDisplayStatus,
  type OrderLifecycleStatus,
} from './orders.service';

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB

function IsCheckoutPhone(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object, propertyName) => {
    registerDecorator({
      name: 'isCheckoutPhone',
      target: object.constructor,
      propertyName: String(propertyName),
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          if (typeof value !== 'string') return false;
          const dto = args.object as { countryCode?: string };
          return dto.countryCode === 'EG'
            ? /^(?:(?:\+20|0020)\s?1[0125]\d{8}|0?1[0125]\d{8})$/.test(value.trim())
            : /^05\d{8}$/.test(value.trim());
        },
        defaultMessage(args: ValidationArguments): string {
          const dto = args.object as { countryCode?: string };
          return dto.countryCode === 'EG'
            ? 'Egyptian phone number must be a valid mobile number'
            : 'Saudi phone number must use the 05XXXXXXXX format';
        },
      },
    });
  };
}

const ALLOWED_RECEIPT_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

function matchesReceiptMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 5) return false;
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function isSafeReceiptUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('..')) return false;
  if (trimmed.startsWith('/uploads/receipts/')) {
    return /^\/uploads\/receipts\/[a-zA-Z0-9._-]+$/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function extractReceiptUrl(snap: unknown): string | null {
  if (snap && typeof snap === 'object') {
    const val = (snap as Record<string, unknown>).bankTransferReceipt;
    return typeof val === 'string' ? val : null;
  }
  return null;
}

function extractAramexAdminMeta(snap: unknown): {
  labelUrl: string | null;
  aramexShipment: Record<string, unknown> | null;
  aramexAutoError: Record<string, unknown> | null;
} {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    return { labelUrl: null, aramexShipment: null, aramexAutoError: null };
  }
  const obj = snap as Record<string, unknown>;
  const aramexShipment =
    obj.aramexShipment && typeof obj.aramexShipment === 'object' && !Array.isArray(obj.aramexShipment)
      ? (obj.aramexShipment as Record<string, unknown>)
      : null;
  const labelUrl =
    typeof obj.labelUrl === 'string' && obj.labelUrl.trim()
      ? obj.labelUrl.trim()
      : aramexShipment && typeof aramexShipment.labelUrl === 'string' && aramexShipment.labelUrl.trim()
        ? aramexShipment.labelUrl.trim()
        : null;
  const aramexAutoError =
    obj.aramexAutoError && typeof obj.aramexAutoError === 'object' && !Array.isArray(obj.aramexAutoError)
      ? (obj.aramexAutoError as Record<string, unknown>)
      : null;
  return { labelUrl, aramexShipment, aramexAutoError };
}

class OrderLineItemInputDto {
  @ApiProperty({ example: 'OUD-001' }) @IsString() sku!: string;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) qty!: number;
}

class CreateOrderDto {
  // Storefront direct checkout fields
  @ApiPropertyOptional({ example: 'أحمد العتيبي' }) @IsOptional() @IsString() customerName?: string;
  @ApiPropertyOptional({ example: 'ahmed@example.com' }) @IsOptional() @IsEmail() customerEmail?: string;
  @ApiPropertyOptional({ example: '0501234567' })
  @IsOptional()
  @IsString()
  @IsCheckoutPhone()
  customerPhone?: string;
  @ApiPropertyOptional({ enum: ['SA', 'EG'], default: 'SA' })
  @IsOptional()
  @IsIn(['SA', 'EG'])
  countryCode?: 'SA' | 'EG';
  @ApiPropertyOptional({ example: 'Riyadh' }) @IsOptional() @IsString() city?: string;
  @ApiPropertyOptional({ example: 'King Fahd Rd, Bldg 12' }) @IsOptional() @IsString() address?: string;
  @ApiPropertyOptional({ example: 'Al Olaya' }) @IsOptional() @IsString() @MaxLength(120) district?: string;
  @ApiPropertyOptional({ example: 'Riyadh Region' }) @IsOptional() @IsString() @MaxLength(120) region?: string;
  @ApiPropertyOptional({ example: '12211' }) @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @ApiPropertyOptional({ example: 'cod' }) @IsOptional() @IsString() paymentMethodKey?: string;
  @ApiPropertyOptional({ enum: ['manual', 'carrier', 'none'] })
  @IsOptional()
  @IsIn(['manual', 'carrier', 'none'])
  shippingMode?: 'manual' | 'carrier' | 'none';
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

  @ApiPropertyOptional({ example: '/uploads/receipts/example.pdf' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bankTransferReceipt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() customerNote?: string;
}

class UpdateOrderStatusDto {
  @ApiProperty({ enum: ORDER_LIFECYCLE_STATUSES })
  @IsIn(ORDER_LIFECYCLE_STATUSES)
  status!: OrderLifecycleStatus;

  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  @ApiPropertyOptional({ enum: ShippingStatus })
  @IsOptional()
  @IsEnum(ShippingStatus)
  shippingStatus?: ShippingStatus;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) carrierName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}

class ReviewBankTransferDto {
  @ApiProperty({ enum: ['APPROVED', 'REJECTED'] })
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  private readonly receiptsDir = path.resolve(process.cwd(), 'uploads', 'receipts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
  ) {}

  @Post('bank-transfer-receipt')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOperation({ summary: 'Upload bank transfer receipt (JPEG/PNG/WebP/GIF/PDF, max 5MB)' })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_RECEIPT_BYTES },
    }),
  )
  async uploadBankTransferReceipt(@UploadedFile() file?: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new BadRequestException('Receipt file is required under field "file"');
    }

    const ext = ALLOWED_RECEIPT_TYPES[file.mimetype];
    if (!ext || !matchesReceiptMagicBytes(file.buffer, file.mimetype)) {
      throw new BadRequestException(
        'Only valid JPEG, PNG, WebP, GIF, or PDF receipt files are allowed',
      );
    }

    await mkdir(this.receiptsDir, { recursive: true });

    const filename = `${randomUUID()}.${ext}`;
    const targetPath = path.resolve(this.receiptsDir, filename);
    if (!targetPath.startsWith(this.receiptsDir + path.sep)) {
      throw new BadRequestException('Invalid upload destination');
    }

    await writeFile(targetPath, file.buffer);
    const publicUrl = `/uploads/receipts/${filename}`;

    return {
      success: true,
      data: {
        publicUrl,
        mimeType: file.mimetype,
        sizeBytes: file.size,
      },
    };
  }

  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Create order from storefront payload or authenticated customer cart' })
  async create(@Req() req: AuthenticatedRequest, @Body() dto: CreateOrderDto) {
    if (dto.items?.length) {
      const requiresAddress = dto.shippingMode !== 'none';
      if (
        !dto.customerName?.trim() ||
        !dto.customerEmail?.trim() ||
        !dto.customerPhone?.trim() ||
        !dto.paymentMethodKey?.trim() ||
        !dto.shippingMode ||
        (requiresAddress && (!dto.city?.trim() || !dto.address?.trim()))
      ) {
        throw new BadRequestException(
          'customerName, customerEmail, customerPhone, paymentMethodKey, and shippingMode (plus city and address when shipping is required) are required',
        );
      }

      if (dto.bankTransferReceipt && !isSafeReceiptUrl(dto.bankTransferReceipt)) {
        throw new BadRequestException('Invalid bankTransferReceipt URL');
      }

      const data = await this.ordersService.createDirectOrder({
        customerName: dto.customerName,
        customerEmail: dto.customerEmail,
        customerPhone: dto.customerPhone,
        countryCode: dto.countryCode ?? 'SA',
        city: dto.city?.trim() || '',
        address: dto.address?.trim() || '',
        district: dto.district?.trim(),
        region: dto.region?.trim(),
        postalCode: dto.postalCode?.trim(),
        paymentMethodKey: dto.paymentMethodKey,
        shippingMode: dto.shippingMode,
        carrierKey: dto.carrierKey,
        promoCode: dto.promoCode,
        customerNote: dto.customerNote,
        bankTransferReceipt: dto.bankTransferReceipt,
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
      data: data.map((order) => ({
        ...order,
        displayStatus: resolveOrderDisplayStatus(order),
        timeline: order.statusHistory,
      })),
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
      data: data.map((order) => ({
        ...order,
        ...extractAramexAdminMeta(order.shippingAddressSnap),
        displayStatus: resolveOrderDisplayStatus(order),
        bankTransferReceipt: extractReceiptUrl(order.shippingAddressSnap),
        timeline: order.statusHistory,
      })),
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
    return {
      success: true,
      data: {
        ...order,
        ...(isAdmin ? extractAramexAdminMeta(order.shippingAddressSnap) : {}),
        displayStatus: resolveOrderDisplayStatus(order),
        bankTransferReceipt: extractReceiptUrl(order.shippingAddressSnap),
        timeline: order.statusHistory,
      },
    };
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
      {
        paymentStatus: dto.paymentStatus,
        shippingStatus: dto.shippingStatus,
        carrierName: dto.carrierName,
      },
    );
    return { success: true, data };
  }

  @Post(':id/bank-transfer/review')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Approve or reject a bank transfer receipt (Admin)' })
  async reviewBankTransfer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewBankTransferDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.ordersService.reviewBankTransfer(
      id,
      dto.decision,
      req.user!.sub,
      dto.note,
    );
    return { success: true, data };
  }
}
