import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Coupon, CouponType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';

export interface PublicCouponDto {
  id: string;
  code: string;
  labelAr: string;
  labelEn: string;
  discountType: 'percentage' | 'fixed';
  value: number;
  minOrderSar: number;
  maxDiscountSar: number | null;
  startsAt: string | null;
  endsAt: string | null;
  maxUses: number | null;
  usedCount: number;
  enabled: boolean;
  showInStorefront: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CouponValidationResult {
  valid: boolean;
  coupon: PublicCouponDto | null;
  discountAmount: number;
  reason: string | null;
}

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  serializeCoupon(coupon: Coupon): PublicCouponDto {
    return {
      id: coupon.id,
      code: coupon.code,
      labelAr: coupon.labelAr,
      labelEn: coupon.labelEn,
      discountType: coupon.type === 'PERCENTAGE' ? 'percentage' : 'fixed',
      value: Number(coupon.value),
      minOrderSar: coupon.minOrderAmount ? Number(coupon.minOrderAmount) : 0,
      maxDiscountSar: coupon.maxDiscountAmount ? Number(coupon.maxDiscountAmount) : null,
      startsAt: coupon.startsAt ? coupon.startsAt.toISOString() : null,
      endsAt: coupon.expiresAt ? coupon.expiresAt.toISOString() : null,
      maxUses: coupon.usageLimit ?? null,
      usedCount: coupon.usedCount,
      enabled: coupon.isActive,
      showInStorefront: coupon.showInStorefront,
      createdAt: coupon.createdAt.toISOString(),
      updatedAt: coupon.updatedAt.toISOString(),
    };
  }

  private toPrismaType(discountType: 'percentage' | 'fixed'): CouponType {
    return discountType === 'percentage' ? CouponType.PERCENTAGE : CouponType.FIXED;
  }

  private assertBusinessRules(input: {
    discountType: 'percentage' | 'fixed';
    value: number;
    minOrderSar: number;
    maxUses: number | null;
    startsAt: Date | null;
    endsAt: Date | null;
  }): void {
    if (!Number.isFinite(input.value) || input.value <= 0) {
      throw new BadRequestException('قيمة الخصم يجب أن تكون أكبر من صفر');
    }
    if (input.discountType === 'percentage' && (input.value < 1 || input.value > 100)) {
      throw new BadRequestException('نسبة الخصم يجب أن تكون بين 1 و 100');
    }
    if (!Number.isFinite(input.minOrderSar) || input.minOrderSar < 0) {
      throw new BadRequestException('الحد الأدنى للطلب يجب أن يكون 0 أو أكثر');
    }
    if (input.maxUses !== null && (!Number.isInteger(input.maxUses) || input.maxUses <= 0)) {
      throw new BadRequestException('الحد الأقصى للاستخدام يجب أن يكون أكبر من صفر');
    }
    if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
      throw new BadRequestException('تاريخ انتهاء الكوبون يجب أن يكون بعد تاريخ البداية');
    }
  }

  async listActiveStorefront(): Promise<PublicCouponDto[]> {
    const now = new Date();
    const coupons = await this.prisma.coupon.findMany({
      where: {
        isActive: true,
        showInStorefront: true,
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    return coupons
      .filter((c) => c.usageLimit === null || c.usedCount < c.usageLimit)
      .map((c) => this.serializeCoupon(c));
  }

  async evaluateCoupon(
    codeRaw: string,
    subtotalSar: number | Prisma.Decimal,
    tx?: Prisma.TransactionClient,
  ): Promise<CouponValidationResult & { entity: Coupon | null; discountDecimal: Prisma.Decimal }> {
    const db = tx ?? this.prisma;
    const code = codeRaw.trim().toUpperCase();
    const subtotal = new Prisma.Decimal(subtotalSar).toDecimalPlaces(2);

    if (subtotal.lt(0)) {
      throw new BadRequestException('المبلغ الفرعي غير صالح');
    }

    const coupon = await db.coupon.findUnique({ where: { code } });
    if (!coupon) {
      return {
        valid: false,
        coupon: null,
        entity: null,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: 'كود الخصم غير موجود',
      };
    }

    const dto = this.serializeCoupon(coupon);
    if (!coupon.isActive) {
      return {
        valid: false,
        coupon: dto,
        entity: coupon,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: 'كود الخصم غير مفعّل حالياً',
      };
    }

    const now = new Date();
    if (coupon.startsAt && coupon.startsAt > now) {
      return {
        valid: false,
        coupon: dto,
        entity: coupon,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: 'كود الخصم لم يبدأ بعد',
      };
    }
    if (coupon.expiresAt && coupon.expiresAt <= now) {
      return {
        valid: false,
        coupon: dto,
        entity: coupon,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: 'انتهت صلاحية كود الخصم',
      };
    }
    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
      return {
        valid: false,
        coupon: dto,
        entity: coupon,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: 'تم استنفاد الحد الأقصى لاستخدام كود الخصم',
      };
    }
    if (coupon.minOrderAmount && subtotal.lt(coupon.minOrderAmount)) {
      return {
        valid: false,
        coupon: dto,
        entity: coupon,
        discountAmount: 0,
        discountDecimal: new Prisma.Decimal(0),
        reason: `الحد الأدنى للطلب لاستخدام هذا الكود هو ${coupon.minOrderAmount.toFixed(2)} ر.س`,
      };
    }

    let discountDecimal = new Prisma.Decimal(0);
    if (coupon.type === 'FIXED') {
      discountDecimal = Prisma.Decimal.min(coupon.value, subtotal);
    } else if (coupon.type === 'PERCENTAGE') {
      discountDecimal = subtotal.mul(coupon.value).div(100).toDecimalPlaces(2);
      if (coupon.maxDiscountAmount) {
        discountDecimal = Prisma.Decimal.min(discountDecimal, coupon.maxDiscountAmount);
      }
      discountDecimal = Prisma.Decimal.min(discountDecimal, subtotal);
    }
    discountDecimal = discountDecimal.toDecimalPlaces(2);

    return {
      valid: true,
      coupon: dto,
      entity: coupon,
      discountAmount: Number(discountDecimal),
      discountDecimal,
      reason: null,
    };
  }

  async validatePublic(codeRaw: string, subtotalSar: number): Promise<CouponValidationResult> {
    const result = await this.evaluateCoupon(codeRaw, subtotalSar);
    return {
      valid: result.valid,
      coupon: result.coupon,
      discountAmount: result.discountAmount,
      reason: result.reason,
    };
  }

  async consumeCouponAtomically(
    tx: Prisma.TransactionClient,
    params: {
      couponId: string;
      orderId: string;
      customerId: string | null;
      discount: Prisma.Decimal;
    },
  ): Promise<void> {
    const affected = await tx.$executeRaw`
      UPDATE "coupons"
      SET "used_count" = "used_count" + 1, "updated_at" = NOW()
      WHERE "id" = ${params.couponId}::uuid
        AND "is_active" = true
        AND ("usage_limit" IS NULL OR "used_count" < "usage_limit")
    `;
    if (affected !== 1) {
      throw new ConflictException('تم استنفاد الحد الأقصى لاستخدام كود الخصم');
    }

    await tx.couponUsage.create({
      data: {
        couponId: params.couponId,
        orderId: params.orderId,
        customerId: params.customerId,
        discount: params.discount,
      },
    });
  }

  async listAdmin(): Promise<PublicCouponDto[]> {
    const coupons = await this.prisma.coupon.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return coupons.map((c) => this.serializeCoupon(c));
  }

  async createAdmin(dto: CreateCouponDto): Promise<PublicCouponDto> {
    const code = dto.code.trim().toUpperCase();
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;

    this.assertBusinessRules({
      discountType: dto.discountType,
      value: dto.value,
      minOrderSar: dto.minOrderSar,
      maxUses: dto.maxUses ?? null,
      startsAt,
      endsAt,
    });

    const existing = await this.prisma.coupon.findUnique({ where: { code } });
    if (existing) {
      throw new ConflictException(`كود الخصم "${code}" مستخدم مسبقاً`);
    }

    const created = await this.prisma.coupon.create({
      data: {
        code,
        labelAr: dto.labelAr.trim(),
        labelEn: dto.labelEn.trim(),
        type: this.toPrismaType(dto.discountType),
        value: new Prisma.Decimal(dto.value).toDecimalPlaces(2),
        minOrderAmount: new Prisma.Decimal(dto.minOrderSar).toDecimalPlaces(2),
        maxDiscountAmount:
          dto.maxDiscountSar !== undefined && dto.maxDiscountSar !== null
            ? new Prisma.Decimal(dto.maxDiscountSar).toDecimalPlaces(2)
            : null,
        usageLimit: dto.maxUses ?? null,
        startsAt,
        expiresAt: endsAt,
        isActive: dto.enabled ?? true,
        showInStorefront: dto.showInStorefront ?? false,
      },
    });

    return this.serializeCoupon(created);
  }

  async updateAdmin(id: string, dto: UpdateCouponDto): Promise<PublicCouponDto> {
    const existing = await this.prisma.coupon.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Coupon not found');
    }

    const nextCode = dto.code !== undefined ? dto.code.trim().toUpperCase() : existing.code;
    if (nextCode !== existing.code) {
      const duplicate = await this.prisma.coupon.findUnique({ where: { code: nextCode } });
      if (duplicate) {
        throw new ConflictException(`كود الخصم "${nextCode}" مستخدم مسبقاً`);
      }
    }

    const nextDiscountType: 'percentage' | 'fixed' =
      dto.discountType ?? (existing.type === 'PERCENTAGE' ? 'percentage' : 'fixed');
    const nextValue = dto.value ?? Number(existing.value);
    const nextMinOrder =
      dto.minOrderSar ?? (existing.minOrderAmount ? Number(existing.minOrderAmount) : 0);
    const nextMaxUses =
      dto.maxUses !== undefined ? dto.maxUses : existing.usageLimit;
    const nextStartsAt =
      dto.startsAt !== undefined
        ? dto.startsAt
          ? new Date(dto.startsAt)
          : null
        : existing.startsAt;
    const nextEndsAt =
      dto.endsAt !== undefined
        ? dto.endsAt
          ? new Date(dto.endsAt)
          : null
        : existing.expiresAt;

    this.assertBusinessRules({
      discountType: nextDiscountType,
      value: nextValue,
      minOrderSar: nextMinOrder,
      maxUses: nextMaxUses,
      startsAt: nextStartsAt,
      endsAt: nextEndsAt,
    });

    const updated = await this.prisma.coupon.update({
      where: { id },
      data: {
        code: nextCode,
        ...(dto.labelAr !== undefined ? { labelAr: dto.labelAr.trim() } : {}),
        ...(dto.labelEn !== undefined ? { labelEn: dto.labelEn.trim() } : {}),
        type: this.toPrismaType(nextDiscountType),
        value: new Prisma.Decimal(nextValue).toDecimalPlaces(2),
        minOrderAmount: new Prisma.Decimal(nextMinOrder).toDecimalPlaces(2),
        ...(dto.maxDiscountSar !== undefined
          ? {
              maxDiscountAmount:
                dto.maxDiscountSar === null
                  ? null
                  : new Prisma.Decimal(dto.maxDiscountSar).toDecimalPlaces(2),
            }
          : {}),
        usageLimit: nextMaxUses,
        startsAt: nextStartsAt,
        expiresAt: nextEndsAt,
        ...(dto.enabled !== undefined ? { isActive: dto.enabled } : {}),
        ...(dto.showInStorefront !== undefined ? { showInStorefront: dto.showInStorefront } : {}),
      },
    });

    return this.serializeCoupon(updated);
  }

  async deleteAdmin(id: string): Promise<{ deleted: true; id: string }> {
    const existing = await this.prisma.coupon.findUnique({
      where: { id },
      include: { _count: { select: { usages: true } } },
    });
    if (!existing) {
      throw new NotFoundException('Coupon not found');
    }
    if (existing._count.usages > 0) {
      throw new ConflictException(
        'لا يمكن حذف كوبون مرتبط بطلبات سابقة؛ يمكنك تعطيله بدلاً من ذلك',
      );
    }
    await this.prisma.coupon.delete({ where: { id } });
    return { deleted: true, id };
  }
}
