import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsOptional, IsString, IsUUID, Min, ValidateNested } from 'class-validator';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequireActor } from '../../common/auth/permissions.decorator';
import { CartService } from './cart.service';

class AddCartItemDto {
  @ApiProperty() @IsUUID() productId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() variantId?: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) quantity!: number;
}

class UpdateCartQtyDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) quantity!: number;
}

class ReplaceCartItemDto {
  @ApiProperty({ example: 'OUD-001' }) @IsString() sku!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) qty!: number;
}

class ReplaceCartDto {
  @ApiProperty({ type: [ReplaceCartItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReplaceCartItemDto)
  items!: ReplaceCartItemDto[];
}

@ApiTags('Cart')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireActor('CUSTOMER')
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Get authenticated customer cart with server-computed Decimal totals' })
  async getCart(@Req() req: AuthenticatedRequest) {
    const data = await this.cartService.computeCart(req.user!.sub);
    return { success: true, data };
  }

  @Put()
  @ApiOperation({ summary: 'Save/replace authenticated customer cart items by SKU' })
  async replaceCart(@Req() req: AuthenticatedRequest, @Body() dto: ReplaceCartDto) {
    const data = await this.cartService.replaceCartBySku(req.user!.sub, dto.items);
    return { success: true, data };
  }

  @Post('items')
  @ApiOperation({ summary: 'Add item to cart' })
  async addItem(@Req() req: AuthenticatedRequest, @Body() dto: AddCartItemDto) {
    const data = await this.cartService.addItem(req.user!.sub, dto.productId, dto.quantity, dto.variantId);
    return { success: true, data };
  }

  @Patch('items/:itemId')
  @ApiOperation({ summary: 'Update cart item quantity (0 removes)' })
  async updateQty(
    @Req() req: AuthenticatedRequest,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateCartQtyDto,
  ) {
    const data = await this.cartService.updateItemQty(req.user!.sub, itemId, dto.quantity);
    return { success: true, data };
  }

  @Delete('items/:itemId')
  @ApiOperation({ summary: 'Remove item from cart' })
  async removeItem(@Req() req: AuthenticatedRequest, @Param('itemId', ParseUUIDPipe) itemId: string) {
    const data = await this.cartService.removeItem(req.user!.sub, itemId);
    return { success: true, data };
  }
}
