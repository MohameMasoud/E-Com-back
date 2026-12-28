import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export interface StockTarget {
  productId?: string | null;
  variantId?: string | null;
  quantity: number;
  referenceId: string;
  actorId?: string | null;
}

/**
 * Atomic inventory service preventing concurrent overselling via conditional SQL updates.
 * Accepts an optional Prisma TransactionClient so reservations run atomically with order creation.
 */
@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async reserveStock(
    target: StockTarget,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<{ inventoryId: string; availableAfter: number }> {
    if (target.quantity <= 0) {
      throw new ConflictException('Reservation quantity must be positive');
    }

    const updated = target.variantId
      ? await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET reserved_qty = reserved_qty + ${target.quantity}, updated_at = NOW()
          WHERE variant_id = ${target.variantId}::uuid
            AND (on_hand_qty - reserved_qty) >= ${target.quantity}
          RETURNING id, on_hand_qty, reserved_qty
        `
      : await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET reserved_qty = reserved_qty + ${target.quantity}, updated_at = NOW()
          WHERE product_id = ${target.productId}::uuid
            AND (on_hand_qty - reserved_qty) >= ${target.quantity}
          RETURNING id, on_hand_qty, reserved_qty
        `;

    const row = updated[0];
    if (!row) {
      throw new ConflictException('Insufficient available stock to reserve');
    }

    await tx.inventoryMovement.create({
      data: {
        inventoryId: row.id,
        type: 'SALE_RESERVE',
        deltaQty: -target.quantity,
        balanceAfter: row.on_hand_qty - row.reserved_qty,
        referenceId: target.referenceId,
        actorId: target.actorId ?? null,
      },
    });

    return {
      inventoryId: row.id,
      availableAfter: row.on_hand_qty - row.reserved_qty,
    };
  }

  async releaseReservedStock(
    target: StockTarget,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const updated = target.variantId
      ? await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET reserved_qty = GREATEST(reserved_qty - ${target.quantity}, 0), updated_at = NOW()
          WHERE variant_id = ${target.variantId}::uuid
          RETURNING id, on_hand_qty, reserved_qty
        `
      : await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET reserved_qty = GREATEST(reserved_qty - ${target.quantity}, 0), updated_at = NOW()
          WHERE product_id = ${target.productId}::uuid
          RETURNING id, on_hand_qty, reserved_qty
        `;

    const row = updated[0];
    if (!row) return;

    await tx.inventoryMovement.create({
      data: {
        inventoryId: row.id,
        type: 'SALE_RELEASE',
        deltaQty: target.quantity,
        balanceAfter: row.on_hand_qty - row.reserved_qty,
        referenceId: target.referenceId,
        actorId: target.actorId ?? null,
      },
    });
  }

  async commitReservedStock(
    target: StockTarget,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const updated = target.variantId
      ? await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET on_hand_qty = on_hand_qty - ${target.quantity},
              reserved_qty = GREATEST(reserved_qty - ${target.quantity}, 0),
              updated_at = NOW()
          WHERE variant_id = ${target.variantId}::uuid
            AND on_hand_qty >= ${target.quantity}
          RETURNING id, on_hand_qty, reserved_qty
        `
      : await tx.$queryRaw<Array<{ id: string; on_hand_qty: number; reserved_qty: number }>>`
          UPDATE inventory
          SET on_hand_qty = on_hand_qty - ${target.quantity},
              reserved_qty = GREATEST(reserved_qty - ${target.quantity}, 0),
              updated_at = NOW()
          WHERE product_id = ${target.productId}::uuid
            AND on_hand_qty >= ${target.quantity}
          RETURNING id, on_hand_qty, reserved_qty
        `;

    const row = updated[0];
    if (!row) {
      throw new ConflictException('Failed to commit stock: insufficient on-hand quantity');
    }

    await tx.inventoryMovement.create({
      data: {
        inventoryId: row.id,
        type: 'SALE_COMMIT',
        deltaQty: -target.quantity,
        balanceAfter: row.on_hand_qty - row.reserved_qty,
        referenceId: target.referenceId,
        actorId: target.actorId ?? null,
      },
    });
  }

  async adminAdjust(inventoryId: string, deltaQty: number, reason: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.inventory.findUnique({ where: { id: inventoryId } });
      if (!existing) {
        throw new NotFoundException('Inventory record not found');
      }

      const nextOnHand = existing.onHandQty + deltaQty;
      if (nextOnHand < existing.reservedQty || nextOnHand < 0) {
        throw new ConflictException('Adjustment cannot drop on-hand stock below reserved quantity');
      }

      const updated = await tx.inventory.update({
        where: { id: inventoryId },
        data: { onHandQty: nextOnHand },
      });

      await tx.inventoryMovement.create({
        data: {
          inventoryId,
          type: 'ADMIN_ADJUST',
          deltaQty,
          balanceAfter: updated.onHandQty - updated.reservedQty,
          reason,
          actorId,
        },
      });

      return updated;
    });
  }
}
