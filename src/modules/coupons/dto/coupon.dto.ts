import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  COUPON_CODE_REGEX,
  IsAfterDateField,
} from '../../../common/validators/saudi.validators';

const normalizeCouponCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

@ValidatorConstraint({ name: 'percentageBounds', async: false })
class PercentageBoundsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (value === undefined || value === null) return true;
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return false;
    const obj = args.object as { discountType?: string };
    if (obj.discountType === 'percentage') {
      return num >= 1 && num <= 100;
    }
    return true;
  }

  defaultMessage(args: ValidationArguments): string {
    const obj = args.object as { discountType?: string };
    if (obj.discountType === 'percentage') {
      return 'Percentage discount value must be between 1 and 100';
    }
    return 'Discount value must be greater than 0';
  }
}

export class ValidateCouponDto {
  @ApiProperty({ example: 'WELCOME10' })
  @Transform(normalizeCouponCode)
  @IsString()
  @Matches(COUPON_CODE_REGEX, {
    message: 'Coupon code must be 3-32 characters using A-Z, 0-9, _ or -',
  })
  code!: string;

  @ApiProperty({ example: 350 })
  @IsNumber()
  @Min(0)
  subtotalSar!: number;
}

export class CreateCouponDto {
  @ApiProperty({ example: 'EID20' })
  @Transform(normalizeCouponCode)
  @IsString()
  @Matches(COUPON_CODE_REGEX, {
    message: 'Coupon code must be 3-32 characters using A-Z, 0-9, _ or -',
  })
  code!: string;

  @ApiProperty({ example: 'خصم العيد 20%' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  labelAr!: string;

  @ApiProperty({ example: 'Eid 20% Off' })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  labelEn!: string;

  @ApiProperty({ enum: ['percentage', 'fixed'] })
  @IsIn(['percentage', 'fixed'])
  discountType!: 'percentage' | 'fixed';

  @ApiProperty({ example: 20 })
  @IsNumber()
  @Min(0.01)
  @Validate(PercentageBoundsConstraint)
  value!: number;

  @ApiProperty({ example: 100 })
  @IsNumber()
  @Min(0)
  minOrderSar!: number;

  @ApiPropertyOptional({ example: 150, nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  maxDiscountSar?: number | null;

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00.000Z', nullable: true })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({ example: '2026-12-31T23:59:59.000Z', nullable: true })
  @IsOptional()
  @IsISO8601()
  @IsAfterDateField('startsAt', { message: 'endsAt must be strictly after startsAt' })
  endsAt?: string | null;

  @ApiPropertyOptional({ example: 500, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUses?: number | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  showInStorefront?: boolean;
}

export class UpdateCouponDto {
  @ApiPropertyOptional({ example: 'EID20' })
  @IsOptional()
  @Transform(normalizeCouponCode)
  @IsString()
  @Matches(COUPON_CODE_REGEX, {
    message: 'Coupon code must be 3-32 characters using A-Z, 0-9, _ or -',
  })
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  labelAr?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  labelEn?: string;

  @ApiPropertyOptional({ enum: ['percentage', 'fixed'] })
  @IsOptional()
  @IsIn(['percentage', 'fixed'])
  discountType?: 'percentage' | 'fixed';

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Validate(PercentageBoundsConstraint)
  value?: number;

  @ApiPropertyOptional({ example: 100 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  minOrderSar?: number;

  @ApiPropertyOptional({ example: 150, nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  maxDiscountSar?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601()
  @IsAfterDateField('startsAt', { message: 'endsAt must be strictly after startsAt' })
  endsAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUses?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showInStorefront?: boolean;
}
