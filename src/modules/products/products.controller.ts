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
import { createHash } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { CreateProductDto, UpdateProductDto } from './dto/product.dto';

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 140) || 'category';
}

function buildStorageKeyForUrl(url: string): string {
  const hash = createHash('sha256').update(url).digest('hex').slice(0, 32);
  return `external-${hash}`;
}

const PRODUCT_SHIPPING_FLAGS_KEY = 'product_shipping_flags';

function mapProductResponse<
  T extends {
    id: string;
    images?: Array<{ mediaAsset?: { publicUrl: string } | null }>;
    categories?: Array<{ category?: { slug: string; nameAr: string; nameEn: string } | null }>;
    inventory?: { onHandQty: number; reservedQty: number } | null;
  },
>(product: T, shippingFlags: Record<string, boolean> = {}) {
  const imageUrls = (product.images ?? [])
    .map((img) => img.mediaAsset?.publicUrl)
    .filter((url): url is string => Boolean(url));
  const primaryCategory = product.categories?.[0]?.category;
  const availableQty = product.inventory
    ? product.inventory.onHandQty - product.inventory.reservedQty
    : 0;

  return {
    ...product,
    imageUrls,
    category: primaryCategory?.slug ?? primaryCategory?.nameEn ?? null,
    availableQty,
    requiresShipping: shippingFlags[product.id] !== false,
  };
}

@ApiTags('Products')
@Controller('products')
export class ProductsController {
  constructor(private readonly prisma: PrismaService) {}

  private async readShippingFlags(
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<Record<string, boolean>> {
    const setting = await client.storeSetting.findUnique({
      where: { key: PRODUCT_SHIPPING_FLAGS_KEY },
      select: { value: true },
    });
    if (!setting?.value || typeof setting.value !== 'object' || Array.isArray(setting.value)) {
      return {};
    }
    const result: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(setting.value as Record<string, unknown>)) {
      if (typeof v === 'boolean') {
        result[k] = v;
      }
    }
    return result;
  }

  private async writeShippingFlag(
    tx: Prisma.TransactionClient,
    productId: string,
    requiresShipping: boolean,
  ): Promise<Record<string, boolean>> {
    const current = await this.readShippingFlags(tx);
    const next: Record<string, boolean> = { ...current };
    if (requiresShipping) {
      delete next[productId];
    } else {
      next[productId] = false;
    }
    await tx.storeSetting.upsert({
      where: { key: PRODUCT_SHIPPING_FLAGS_KEY },
      update: {
        value: next as unknown as Prisma.InputJsonValue,
        isPublic: false,
        description: 'Per-product requiresShipping override flags (false = no shipping required)',
      },
      create: {
        key: PRODUCT_SHIPPING_FLAGS_KEY,
        value: next as unknown as Prisma.InputJsonValue,
        isPublic: false,
        description: 'Per-product requiresShipping override flags (false = no shipping required)',
      },
    });
    return next;
  }

  private async resolveCategoryIds(
    tx: Prisma.TransactionClient,
    categoryIds?: string[],
    categoryInput?: string,
  ): Promise<string[] | undefined> {
    if (categoryIds?.length) {
      return categoryIds;
    }
    if (!categoryInput?.trim()) {
      return undefined;
    }

    const raw = categoryInput.trim();
    const candidateSlug = slugify(raw);
    const existing = await tx.category.findFirst({
      where: {
        OR: [
          { slug: candidateSlug },
          { nameEn: { equals: raw, mode: 'insensitive' } },
          { nameAr: { equals: raw, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });

    if (existing) {
      return [existing.id];
    }

    const created = await tx.category.create({
      data: {
        slug: candidateSlug,
        nameAr: raw,
        nameEn: raw,
        isActive: true,
      },
      select: { id: true },
    });
    return [created.id];
  }

  private async syncProductImages(
    tx: Prisma.TransactionClient,
    productId: string,
    imageUrls: string[],
    altAr?: string,
    altEn?: string,
  ): Promise<void> {
    await tx.productImage.deleteMany({ where: { productId } });

    for (let index = 0; index < imageUrls.length; index++) {
      const publicUrl = imageUrls[index]!.trim();
      if (!publicUrl) continue;

      let mediaAsset = await tx.mediaAsset.findFirst({
        where: { publicUrl },
        select: { id: true },
      });

      if (!mediaAsset) {
        mediaAsset = await tx.mediaAsset.upsert({
          where: { storageKey: buildStorageKeyForUrl(publicUrl) },
          update: { publicUrl },
          create: {
            storageProvider: publicUrl.startsWith('/uploads/') ? 'local' : 'external',
            storageKey: buildStorageKeyForUrl(publicUrl),
            publicUrl,
            mimeType: 'image/jpeg',
            sizeBytes: 0,
            altAr: altAr ?? null,
            altEn: altEn ?? null,
          },
          select: { id: true },
        });
      }

      await tx.productImage.create({
        data: {
          productId,
          mediaAssetId: mediaAsset.id,
          sortOrder: index,
          isPrimary: index === 0,
        },
      });
    }
  }

  @Get()
  @ApiOperation({ summary: 'List published products with search, category filter & pagination' })
  async listPublic(
    @Query('search') search?: string,
    @Query('categorySlug') categorySlug?: string,
    @Query('category') category?: string,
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

    const catFilter = (categorySlug ?? category)?.trim();
    if (catFilter) {
      where.categories = {
        some: {
          category: {
            OR: [
              { slug: catFilter },
              { nameEn: { equals: catFilter, mode: 'insensitive' } },
              { nameAr: { equals: catFilter, mode: 'insensitive' } },
            ],
          },
        },
      };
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

    const shippingFlags = await this.readShippingFlags();

    return {
      success: true,
      data: items.map((p) => mapProductResponse(p, shippingFlags)),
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
    const shippingFlags = await this.readShippingFlags();
    return { success: true, data: mapProductResponse(product, shippingFlags) };
  }

  @Post()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiOperation({ summary: 'Create a product and initial inventory record (Admin)' })
  async create(@Body() dto: CreateProductDto) {
    const created = await this.prisma.$transaction(async (tx) => {
      const resolvedCategoryIds = await this.resolveCategoryIds(tx, dto.categoryIds, dto.category);

      const product = await tx.product.create({
        data: {
          slug: dto.slug.trim(),
          sku: dto.sku.trim(),
          barcode: dto.barcode,
          nameAr: dto.nameAr,
          nameEn: dto.nameEn,
          descriptionAr: dto.descriptionAr,
          descriptionEn: dto.descriptionEn,
          regularPrice: new Prisma.Decimal(dto.regularPrice),
          salePrice: dto.salePrice ? new Prisma.Decimal(dto.salePrice) : null,
          regularPriceEgp: dto.regularPriceEgp ? new Prisma.Decimal(dto.regularPriceEgp) : null,
          salePriceEgp: dto.salePriceEgp ? new Prisma.Decimal(dto.salePriceEgp) : null,
          weightGrams: dto.weightGrams ?? 0,
          hasVariants: dto.hasVariants ?? false,
          trackInventory: dto.trackInventory ?? true,
          concentration: dto.concentration ?? null,
          volumeLabel: dto.volumeLabel ?? null,
          notesTopAr: dto.notesTopAr ?? null,
          notesHeartAr: dto.notesHeartAr ?? null,
          notesBaseAr: dto.notesBaseAr ?? null,
          notesTopEn: dto.notesTopEn ?? null,
          notesHeartEn: dto.notesHeartEn ?? null,
          notesBaseEn: dto.notesBaseEn ?? null,
          tagAr: dto.tagAr ?? null,
          tagEn: dto.tagEn ?? null,
          status: dto.status ?? 'DRAFT',
          seoTitle: dto.seoTitle,
          seoDescription: dto.seoDescription,
          categories: resolvedCategoryIds?.length
            ? { create: resolvedCategoryIds.map((categoryId) => ({ categoryId })) }
            : undefined,
        },
      });

      if (dto.imageUrls?.length) {
        await this.syncProductImages(tx, product.id, dto.imageUrls, dto.nameAr, dto.nameEn);
      }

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

      const shippingFlags =
        dto.requiresShipping !== undefined
          ? await this.writeShippingFlag(tx, product.id, dto.requiresShipping)
          : await this.readShippingFlags(tx);

      const full = await tx.product.findUniqueOrThrow({
        where: { id: product.id },
        include: {
          images: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
          categories: { include: { category: { select: { id: true, slug: true, nameAr: true, nameEn: true } } } },
          inventory: { select: { onHandQty: true, reservedQty: true } },
        },
      });
      return { product: full, shippingFlags };
    });

    return { success: true, data: mapProductResponse(created.product, created.shippingFlags) };
  }

  @Patch(':id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiOperation({ summary: 'Update a product (Admin)' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.product.findUnique({ where: { id }, select: { id: true, nameAr: true, nameEn: true } });
      if (!existing) {
        throw new NotFoundException('Product not found');
      }

      const data: Prisma.ProductUpdateInput = {
        ...(dto.slug !== undefined ? { slug: dto.slug.trim() } : {}),
        ...(dto.sku !== undefined ? { sku: dto.sku.trim() } : {}),
        ...(dto.barcode !== undefined ? { barcode: dto.barcode } : {}),
        ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
        ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
        ...(dto.descriptionAr !== undefined ? { descriptionAr: dto.descriptionAr } : {}),
        ...(dto.descriptionEn !== undefined ? { descriptionEn: dto.descriptionEn } : {}),
        ...(dto.weightGrams !== undefined ? { weightGrams: dto.weightGrams } : {}),
        ...(dto.concentration !== undefined ? { concentration: dto.concentration } : {}),
        ...(dto.volumeLabel !== undefined ? { volumeLabel: dto.volumeLabel } : {}),
        ...(dto.notesTopAr !== undefined ? { notesTopAr: dto.notesTopAr } : {}),
        ...(dto.notesHeartAr !== undefined ? { notesHeartAr: dto.notesHeartAr } : {}),
        ...(dto.notesBaseAr !== undefined ? { notesBaseAr: dto.notesBaseAr } : {}),
        ...(dto.notesTopEn !== undefined ? { notesTopEn: dto.notesTopEn } : {}),
        ...(dto.notesHeartEn !== undefined ? { notesHeartEn: dto.notesHeartEn } : {}),
        ...(dto.notesBaseEn !== undefined ? { notesBaseEn: dto.notesBaseEn } : {}),
        ...(dto.tagAr !== undefined ? { tagAr: dto.tagAr } : {}),
        ...(dto.tagEn !== undefined ? { tagEn: dto.tagEn } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.seoTitle !== undefined ? { seoTitle: dto.seoTitle } : {}),
        ...(dto.seoDescription !== undefined ? { seoDescription: dto.seoDescription } : {}),
        ...(dto.regularPrice ? { regularPrice: new Prisma.Decimal(dto.regularPrice) } : {}),
        ...(dto.salePrice !== undefined
          ? { salePrice: dto.salePrice ? new Prisma.Decimal(dto.salePrice) : null }
          : {}),
        ...(dto.regularPriceEgp !== undefined
          ? { regularPriceEgp: dto.regularPriceEgp ? new Prisma.Decimal(dto.regularPriceEgp) : null }
          : {}),
        ...(dto.salePriceEgp !== undefined
          ? { salePriceEgp: dto.salePriceEgp ? new Prisma.Decimal(dto.salePriceEgp) : null }
          : {}),
      };

      await tx.product.update({ where: { id }, data });

      const resolvedCategoryIds = await this.resolveCategoryIds(tx, dto.categoryIds, dto.category);
      if (resolvedCategoryIds) {
        await tx.productCategoryAssignment.deleteMany({ where: { productId: id } });
        if (resolvedCategoryIds.length > 0) {
          await tx.productCategoryAssignment.createMany({
            data: resolvedCategoryIds.map((categoryId) => ({ productId: id, categoryId })),
          });
        }
      }

      if (dto.imageUrls !== undefined) {
        await this.syncProductImages(
          tx,
          id,
          dto.imageUrls,
          dto.nameAr ?? existing.nameAr,
          dto.nameEn ?? existing.nameEn,
        );
      }

      if (dto.initialStock !== undefined) {
        const inv = await tx.inventory.findUnique({ where: { productId: id } });
        if (!inv) {
          const createdInv = await tx.inventory.create({
            data: { productId: id, onHandQty: dto.initialStock, reservedQty: 0 },
          });
          if (dto.initialStock > 0) {
            await tx.inventoryMovement.create({
              data: {
                inventoryId: createdInv.id,
                type: 'ADMIN_ADJUST',
                deltaQty: dto.initialStock,
                balanceAfter: dto.initialStock,
                reason: 'Stock updated from product edit',
              },
            });
          }
        } else {
          const delta = dto.initialStock - inv.onHandQty;
          await tx.inventory.update({
            where: { id: inv.id },
            data: { onHandQty: dto.initialStock },
          });
          if (delta !== 0) {
            await tx.inventoryMovement.create({
              data: {
                inventoryId: inv.id,
                type: 'ADMIN_ADJUST',
                deltaQty: delta,
                balanceAfter: dto.initialStock - inv.reservedQty,
                reason: 'Stock updated from product edit',
              },
            });
          }
        }
      }

      const shippingFlags =
        dto.requiresShipping !== undefined
          ? await this.writeShippingFlag(tx, id, dto.requiresShipping)
          : await this.readShippingFlags(tx);

      const full = await tx.product.findUniqueOrThrow({
        where: { id },
        include: {
          images: { include: { mediaAsset: true }, orderBy: { sortOrder: 'asc' } },
          categories: { include: { category: { select: { id: true, slug: true, nameAr: true, nameEn: true } } } },
          inventory: { select: { onHandQty: true, reservedQty: true } },
        },
      });
      return { product: full, shippingFlags };
    });

    return { success: true, data: mapProductResponse(updated.product, updated.shippingFlags) };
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
