import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, IsString, MinLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';
import { InventoryService } from './inventory.service';

class AdjustInventoryDto {
  @ApiProperty({ description: 'Positive or negative delta quantity' })
  @IsInt()
  deltaQty!: number;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  reason!: string;
}

@ApiTags('Inventory')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}

  @Get()
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'List stock records with available quantity' })
  async list() {
    const records = await this.prisma.inventory.findMany({
      include: { product: { select: { id: true, sku: true, nameAr: true, nameEn: true } }, variant: { select: { id: true, sku: true, titleAr: true, titleEn: true } } },
    });
    return {
      success: true,
      data: records.map((r) => ({
        ...r,
        availableQty: r.onHandQty - r.reservedQty,
        isLowStock: r.onHandQty - r.reservedQty <= r.lowStockThreshold,
      })),
    };
  }

  @Get(':id/movements')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'View movement ledger for an inventory record' })
  async movements(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.prisma.inventoryMovement.findMany({
      where: { inventoryId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { success: true, data };
  }

  @Post(':id/adjust')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Adjust stock quantity with audit reason' })
  async adjust(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdjustInventoryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.inventoryService.adminAdjust(
      id,
      dto.deltaQty,
      dto.reason,
      req.user!.sub,
    );
    return { success: true, data };
  }
}
