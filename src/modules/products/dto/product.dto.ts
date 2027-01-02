import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { ProductStatus } from '@prisma/client';

const DECIMAL_MONEY = /^\d+(\.\d{1,2})?$/;

const toMoneyString = ({ value }: { value: unknown }) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value.toFixed(2);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
};

@ValidatorConstraint({ name: 'safeImageUrl', async: false })
class SafeImageUrlConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (
      (trimmed.startsWith('/uploads/') || trimmed.startsWith('/src/assets/')) &&
      !trimmed.includes('..')
    ) {
      return true;
    }
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return 'Each imageUrl must be a valid http(s) URL, /uploads/, or /src/assets/ path';
  }
}

@ValidatorConstraint({ name: 'positiveMoney', async: false })
class PositiveMoneyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const num = Number(value);
    return Number.isFinite(num) && num > 0;
  }

  defaultMessage(): string {
    return 'regularPrice must be greater than 0';
  }
}

@ValidatorConstraint({ name: 'salePriceLessThanRegular', async: false })
class SalePriceLessThanRegularConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (value === undefined || value === null || value === '') return true;
    const obj = args.object as { regularPrice?: string; regularPriceEgp?: string };
    const regularValue =
      args.property === 'salePriceEgp' ? obj.regularPriceEgp : obj.regularPrice;
    if (!regularValue) return true;
    const sale = Number(value);
    const regular = Number(regularValue);
    if (!Number.isFinite(sale) || !Number.isFinite(regular)) return false;
    return sale >= 0 && sale < regular;
  }

  defaultMessage(): string {
    return 'salePrice must be non-negative and strictly less than regularPrice';
  }
}

export class CreateProductDto {
  @ApiProperty() @IsString() slug!: string;
  @ApiProperty() @IsString() sku!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() barcode?: string;
  @ApiProperty() @IsString() nameAr!: string;
  @ApiProperty() @IsString() nameEn!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionEn?: string;
  @ApiPropertyOptional({ example: 'oud' }) @IsOptional() @IsString() category?: string;

  @ApiProperty({ example: '199.50' })
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY, { message: 'regularPrice must be a valid decimal string (e.g. 199.50)' })
  @Validate(PositiveMoneyConstraint)
  regularPrice!: string;

  @ApiPropertyOptional({ example: '149.00' })
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY, { message: 'salePrice must be a valid decimal string (e.g. 149.00)' })
  @Validate(SalePriceLessThanRegularConstraint)
  salePrice?: string | null;

  @ApiPropertyOptional({ example: '1250.00', description: 'Egyptian-pound price for Egypt storefront orders' })
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(PositiveMoneyConstraint)
  regularPriceEgp?: string;

  @ApiPropertyOptional({ example: '1099.00', description: 'Egyptian-pound sale price' })
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(SalePriceLessThanRegularConstraint)
  salePriceEgp?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) initialStock?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) weightGrams?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() hasVariants?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackInventory?: boolean;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() requiresShipping?: boolean;
  @ApiPropertyOptional({ enum: ProductStatus }) @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('all', { each: true }) categoryIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Validate(SafeImageUrlConstraint, { each: true })
  imageUrls?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() concentration?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() volumeLabel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesTopAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesHeartAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesBaseAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesTopEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesHeartEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesBaseEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tagAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tagEn?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() seoTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() seoDescription?: string;
}

export class UpdateProductDto {
  @ApiPropertyOptional() @IsOptional() @IsString() slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() sku?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() barcode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() nameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionEn?: string;
  @ApiPropertyOptional({ example: 'oud' }) @IsOptional() @IsString() category?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(PositiveMoneyConstraint)
  regularPrice?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(SalePriceLessThanRegularConstraint)
  salePrice?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(PositiveMoneyConstraint)
  regularPriceEgp?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(DECIMAL_MONEY)
  @Validate(SalePriceLessThanRegularConstraint)
  salePriceEgp?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) initialStock?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) weightGrams?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() requiresShipping?: boolean;
  @ApiPropertyOptional({ enum: ProductStatus }) @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('all', { each: true }) categoryIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Validate(SafeImageUrlConstraint, { each: true })
  imageUrls?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() concentration?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() volumeLabel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesTopAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesHeartAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesBaseAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesTopEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesHeartEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notesBaseEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tagAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tagEn?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() seoTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() seoDescription?: string;
}
