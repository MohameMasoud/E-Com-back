import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export interface CartComputation {
  cartId: string;
  currencyCode: string;
  items: Array<{
    id: string;
    productId: string;
    variantId: string | null;
    sku: string;
    nameAr: string;
    nameEn: string;
    unitPrice: string;
    quantity: number;
    lineTotal: string;
    availableQty: number;
  }>;
  subtotal: string;
  taxRate: string;
  taxAmount: string;
  isTaxInclusive: boolean;
  estimatedTotal: string;
}

@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateCustomerCart(customerId: string) {
    const existing = await this.prisma.cart.findFirst({ where: { customerId } });
    if (existing) return existing;
    return this.prisma.cart.create({ data: { customerId, currencyCode: 'SAR' } });
  }

  async addItem(customerId: string, productId: string, quantity: number, variantId?: string) {
    if (quantity < 1) throw new BadRequestException('Quantity must be at least 1');

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { inventory: true, variants: true },
    });
    if (!product || product.status !== 'PUBLISHED') {
      throw new NotFoundException('Product not available');
    }

    const cart = await this.getOrCreateCustomerCart(customerId);
    const existing = await this.prisma.cartItem.findFirst({
      where: { cartId: cart.id, productId, variantId: variantId ?? null },
    });

    if (existing) {
      await this.prisma.cartItem.update({
        where: { id: existing.id },
        data: { quantity: existing.quantity + quantity },
      });
    } else {
      await this.prisma.cartItem.create({
        data: { cartId: cart.id, productId, variantId: variantId ?? null, quantity },
      });
    }

    return this.computeCart(customerId);
  }

  async updateItemQty(customerId: string, itemId: string, quantity: number) {
    const cart = await this.getOrCreateCustomerCart(customerId);
    const item = await this.prisma.cartItem.findFirst({ where: { id: itemId, cartId: cart.id } });
    if (!item) throw new NotFoundException('Cart item not found');

    if (quantity <= 0) {
      await this.prisma.cartItem.delete({ where: { id: item.id } });
    } else {
      await this.prisma.cartItem.update({ where: { id: item.id }, data: { quantity } });
    }

    return this.computeCart(customerId);
  }

  async removeItem(customerId: string, itemId: string) {
    const cart = await this.getOrCreateCustomerCart(customerId);
    await this.prisma.cartItem.deleteMany({ where: { id: itemId, cartId: cart.id } });
    return this.computeCart(customerId);
  }

  async replaceCartBySku(customerId: string, items: Array<{ sku: string; qty: number }>) {
    const cart = await this.getOrCreateCustomerCart(customerId);

    const qtyBySku = new Map<string, number>();
    for (const item of items) {
      const sku = item.sku.trim();
      if (!sku) continue;
      if (!Number.isInteger(item.qty) || item.qty < 0) {
        throw new BadRequestException(`Invalid quantity for SKU "${item.sku}"`);
      }
      if (item.qty === 0) continue;
      qtyBySku.set(sku, (qtyBySku.get(sku) ?? 0) + item.qty);
    }

    const skus = Array.from(qtyBySku.keys());
    const products = skus.length
      ? await this.prisma.product.findMany({
          where: { sku: { in: skus }, status: 'PUBLISHED' },
          select: { id: true, sku: true },
        })
      : [];

    const productBySku = new Map(products.map((p) => [p.sku, p]));

    await this.prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      for (const [sku, quantity] of qtyBySku.entries()) {
        const product = productBySku.get(sku);
        if (!product) {
          throw new NotFoundException(`Product SKU "${sku}" not found or unavailable`);
        }
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            productId: product.id,
            variantId: null,
            quantity,
          },
        });
      }
    });

    return this.computeCart(customerId);
  }

  /**
   * Computes all totals strictly on the backend using Prisma.Decimal (never JS floats).
   */
  async computeCart(customerId: string): Promise<CartComputation> {
    const cart = await this.getOrCreateCustomerCart(customerId);
    const rows = await this.prisma.cartItem.findMany({
      where: { cartId: cart.id },
      include: {
        product: { include: { inventory: true } },
        variant: { include: { inventory: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    let subtotal = new Prisma.Decimal(0);
    const items = rows.map((row) => {
      const unitPrice = row.variant?.priceOverride
        ? row.variant.priceOverride
        : row.product.salePrice ?? row.product.regularPrice;
      const lineTotal = unitPrice.mul(row.quantity).toDecimalPlaces(2);
      subtotal = subtotal.add(lineTotal);

      const inv = row.variant?.inventory ?? row.product.inventory;
      const availableQty = inv ? inv.onHandQty - inv.reservedQty : 0;

      return {
        id: row.id,
        productId: row.productId,
        variantId: row.variantId,
        sku: row.variant?.sku ?? row.product.sku,
        nameAr: row.variant ? `${row.product.nameAr} - ${row.variant.titleAr}` : row.product.nameAr,
        nameEn: row.variant ? `${row.product.nameEn} - ${row.variant.titleEn}` : row.product.nameEn,
        unitPrice: unitPrice.toFixed(2),
        quantity: row.quantity,
        lineTotal: lineTotal.toFixed(2),
        availableQty,
      };
    });

    const taxConfig = await this.prisma.taxConfiguration.findFirst({
      where: { countryCode: 'SA', isDefault: true, isActive: true },
    });
    const taxRate = taxConfig?.taxRate ?? new Prisma.Decimal('0.1500');
    const isTaxInclusive = taxConfig?.isTaxInclusive ?? true;

    let taxAmount = new Prisma.Decimal(0);
    let estimatedTotal = subtotal;

    if (subtotal.gt(0)) {
      if (isTaxInclusive) {
        const divisor = new Prisma.Decimal(1).add(taxRate);
        const net = subtotal.div(divisor).toDecimalPlaces(2);
        taxAmount = subtotal.sub(net).toDecimalPlaces(2);
        estimatedTotal = subtotal;
      } else {
        taxAmount = subtotal.mul(taxRate).toDecimalPlaces(2);
        estimatedTotal = subtotal.add(taxAmount).toDecimalPlaces(2);
      }
    }

    return {
      cartId: cart.id,
      currencyCode: cart.currencyCode,
      items,
      subtotal: subtotal.toFixed(2),
      taxRate: taxRate.toFixed(4),
      taxAmount: taxAmount.toFixed(2),
      isTaxInclusive,
      estimatedTotal: estimatedTotal.toFixed(2),
    };
  }
}
