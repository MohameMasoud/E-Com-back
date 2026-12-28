import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { CreateProductDto, UpdateProductDto } from './dto/product.dto';

@ApiTags('Products')
@Controller('products')
export class ProductsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'List published products with search, category filter & pagination' })
  async listPublic(
    @Query('search') search?: string,
    @Query('categorySlug') categorySlug?: string,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(limitRaw ?? '20', 10) || 20));
    const where: Prisma.ProductWhereInput = { status: 'PUBLISHED' };

    if (search?.trim()) {
      const q = search.trim();
      where.OR = [
        { nameAr: { contains: q, mode: 'insensitive' } },
        { nameEn: { contains: q, mode: 'insensitive' } },
        { sku: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (categorySlug?.trim()) {
      where.categories = { some: { category: { slug: categorySlug.trim() } } };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: {
          images: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
          categories: { include: { category: { select: { id: true, slug: true, nameAr: true, nameEn: true } } } },
          inventory: { select: { onHandQty: true, reservedQty: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      success: true,
      data: items.map((p) => ({
        ...p,
        availableQty: p.inventory ? p.inventory.onHandQty - p.inventory.reservedQty : 0,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Get single published product detail by slug' })
  async getBySlug(@Param('slug') slug: string) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: {
        images: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
        categories: { include: { category: true } },
        variants: { where: { isActive: true }, include: { inventory: true } },
        inventory: true,
      },
    });
    if (!product || product.status !== 'PUBLISHED') {
      throw new NotFoundException('Product not found');
    }
    return { success: true, data: product };
  }

  @Post()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiOperation({ summary: 'Create a product and initial inventory record (Admin)' })
  async create(@Body() dto: CreateProductDto) {
    const created = await this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          slug: dto.slug,
          sku: dto.sku,
          barcode: dto.barcode,
          nameAr: dto.nameAr,
          nameEn: dto.nameEn,
          descriptionAr: dto.descriptionAr,
          descriptionEn: dto.descriptionEn,
          regularPrice: new Prisma.Decimal(dto.regularPrice),
          salePrice: dto.salePrice ? new Prisma.Decimal(dto.salePrice) : null,
          weightGrams: dto.weightGrams ?? 0,
          hasVariants: dto.hasVariants ?? false,
          trackInventory: dto.trackInventory ?? true,
          status: dto.status ?? 'DRAFT',
          seoTitle: dto.seoTitle,
          seoDescription: dto.seoDescription,
          categories: dto.categoryIds?.length
            ? { create: dto.categoryIds.map((categoryId) => ({ categoryId })) }
            : undefined,
        },
      });

      if (!product.hasVariants) {
        const initialQty = dto.initialStock ?? 0;
        const inv = await tx.inventory.create({
          data: { productId: product.id, onHandQty: initialQty, reservedQty: 0 },
        });
        if (initialQty > 0) {
          await tx.inventoryMovement.create({
            data: {
              inventoryId: inv.id,
              type: 'INITIAL_STOCK',
              deltaQty: initialQty,
              balanceAfter: initialQty,
            },
          });
        }
      }

      return product;
    });

    return { success: true, data: created };
  }

  @Patch(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiOperation({ summary: 'Update a product (Admin)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    const data: Prisma.ProductUpdateInput = {
      nameAr: dto.nameAr,
      nameEn: dto.nameEn,
      descriptionAr: dto.descriptionAr,
      descriptionEn: dto.descriptionEn,
      status: dto.status,
      seoTitle: dto.seoTitle,
      seoDescription: dto.seoDescription,
      ...(dto.regularPrice ? { regularPrice: new Prisma.Decimal(dto.regularPrice) } : {}),
      ...(dto.salePrice !== undefined
        ? { salePrice: dto.salePrice ? new Prisma.Decimal(dto.salePrice) : null }
        : {}),
    };
    const updated = await this.prisma.product.update({ where: { id }, data });
    return { success: true, data: updated };
  }

  @Delete(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiOperation({ summary: 'Archive product (soft delete preserving historical order integrity)' })
  async archive(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.prisma.product.update({
      where: { id },
      data: { status: 'ARCHIVED' },
    });
    return { success: true, data };
  }
}
