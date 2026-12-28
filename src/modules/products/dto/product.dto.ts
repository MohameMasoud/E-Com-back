import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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
} from 'class-validator';
import { ProductStatus } from '@prisma/client';

const DECIMAL_MONEY = /^\d+(\.\d{1,2})?$/;

export class CreateProductDto {
  @ApiProperty() @IsString() slug!: string;
  @ApiProperty() @IsString() sku!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() barcode?: string;
  @ApiProperty() @IsString() nameAr!: string;
  @ApiProperty() @IsString() nameEn!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionEn?: string;

  @ApiProperty({ example: '199.50' })
  @IsString()
  @Matches(DECIMAL_MONEY, { message: 'regularPrice must be a valid decimal string (e.g. 199.50)' })
  regularPrice!: string;

  @ApiPropertyOptional({ example: '149.00' })
  @IsOptional()
  @IsString()
  @Matches(DECIMAL_MONEY, { message: 'salePrice must be a valid decimal string (e.g. 149.00)' })
  salePrice?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) initialStock?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) weightGrams?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() hasVariants?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackInventory?: boolean;
  @ApiPropertyOptional({ enum: ProductStatus }) @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('all', { each: true }) categoryIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() seoTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() seoDescription?: string;
}

export class UpdateProductDto {
  @ApiPropertyOptional() @IsOptional() @IsString() nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() nameEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() descriptionEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DECIMAL_MONEY) regularPrice?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DECIMAL_MONEY) salePrice?: string;
  @ApiPropertyOptional({ enum: ProductStatus }) @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() seoTitle?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() seoDescription?: string;
}
