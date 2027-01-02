import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';

@ApiTags('Admin Analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('orders.read')
@Controller('admin/analytics')
export class AnalyticsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Get revenue, order, customer, inventory, and top product analytics' })
  async overview(@Query('days') daysRaw?: string) {
    const parsedDays = Number.parseInt(daysRaw ?? '14', 10);
    const days = Number.isFinite(parsedDays) ? Math.min(365, Math.max(1, parsedDays)) : 14;

    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (days - 1));

    const [orders, payments, inventories, totalCustomers] = await Promise.all([
      this.prisma.order.findMany({
        where: { placedAt: { gte: since } },
        include: { items: true },
        orderBy: { placedAt: 'asc' },
      }),
      this.prisma.payment.findMany({
        where: { createdAt: { gte: since } },
        select: { status: true, amount: true },
      }),
      this.prisma.inventory.findMany({
        select: { onHandQty: true, reservedQty: true, lowStockThreshold: true },
      }),
      this.prisma.customer.count(),
    ]);

    let paidRevenue = 0;
    let paidOrders = 0;
    let pendingOrders = 0;

    const revenueByDate = new Map<string, { revenue: number; orders: number }>();
    for (let i = 0; i < days; i++) {
      const d = new Date(since);
      d.setUTCDate(since.getUTCDate() + i);
      const key = d.toISOString().slice(0, 10);
      revenueByDate.set(key, { revenue: 0, orders: 0 });
    }

    const ordersByStatusMap = new Map<string, number>();
    const topProductsMap = new Map<
      string,
      { sku: string; nameAr: string; nameEn: string; unitsSold: number; revenue: number }
    >();

    for (const order of orders) {
      const status = order.orderStatus;
      ordersByStatusMap.set(status, (ordersByStatusMap.get(status) ?? 0) + 1);
      if (status === 'PENDING') pendingOrders += 1;

      const grandTotal = Number(order.grandTotal) || 0;
      const isPaid = order.paymentStatus === 'PAID';
      if (isPaid) {
        paidRevenue += grandTotal;
        paidOrders += 1;
      }

      const dayKey = order.placedAt.toISOString().slice(0, 10);
      const bucket = revenueByDate.get(dayKey);
      if (bucket) {
        bucket.orders += 1;
        if (isPaid) {
          bucket.revenue += grandTotal;
        }
      }

      for (const item of order.items) {
        const existing = topProductsMap.get(item.sku) ?? {
          sku: item.sku,
          nameAr: item.productNameAr,
          nameEn: item.productNameEn,
          unitsSold: 0,
          revenue: 0,
        };
        existing.unitsSold += item.quantity;
        if (isPaid) {
          existing.revenue += Number(item.lineTotal) || 0;
        }
        topProductsMap.set(item.sku, existing);
      }
    }

    const paymentBreakdownMap = new Map<string, { count: number; amount: number }>();
    for (const payment of payments) {
      const entry = paymentBreakdownMap.get(payment.status) ?? { count: 0, amount: 0 };
      entry.count += 1;
      entry.amount += Number(payment.amount) || 0;
      paymentBreakdownMap.set(payment.status, entry);
    }

    const lowStockCount = inventories.filter(
      (r) => r.onHandQty - r.reservedQty <= r.lowStockThreshold,
    ).length;
    const totalOrders = orders.length;
    const averageOrderValue = paidOrders > 0 ? paidRevenue / paidOrders : 0;
    const paidConversionPercent = totalOrders > 0 ? (paidOrders / totalOrders) * 100 : 0;

    return {
      success: true,
      data: {
        kpis: {
          paidRevenue: Number(paidRevenue.toFixed(2)),
          totalOrders,
          averageOrderValue: Number(averageOrderValue.toFixed(2)),
          pendingOrders,
          lowStockCount,
          totalCustomers,
          paidConversionPercent: Number(paidConversionPercent.toFixed(1)),
        },
        revenueSeries: Array.from(revenueByDate.entries()).map(([date, val]) => ({
          date,
          revenue: Number(val.revenue.toFixed(2)),
          orders: val.orders,
        })),
        ordersByStatus: Array.from(ordersByStatusMap.entries()).map(([status, count]) => ({
          status,
          count,
        })),
        paymentBreakdown: Array.from(paymentBreakdownMap.entries()).map(([status, val]) => ({
          status,
          count: val.count,
          amount: Number(val.amount.toFixed(2)),
        })),
        topProducts: Array.from(topProductsMap.values())
          .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold)
          .slice(0, 8)
          .map((item) => ({ ...item, revenue: Number(item.revenue.toFixed(2)) })),
      },
    };
  }
}
