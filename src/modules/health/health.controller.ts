import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import type { AppEnv } from '../../config/env.validation';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Check API liveness and database connectivity' })
  @ApiResponse({ status: 200, description: 'Service and PostgreSQL are healthy' })
  @ApiResponse({ status: 503, description: 'Database connection check failed' })
  async check() {
    let database: 'connected' | 'unreachable' = 'connected';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = 'unreachable';
      throw new ServiceUnavailableException({
        status: 'degraded',
        database,
        message: 'Database is unreachable',
        timestamp: new Date().toISOString(),
      });
    }

    return {
      success: true,
      data: {
        status: 'ok',
        database,
        defaults: {
          country: this.config.get('DEFAULT_COUNTRY', { infer: true }),
          currency: this.config.get('DEFAULT_CURRENCY', { infer: true }),
          locale: this.config.get('DEFAULT_LOCALE', { infer: true }),
          timezone: this.config.get('DEFAULT_TIMEZONE', { infer: true }),
        },
        timestamp: new Date().toISOString(),
      },
    };
  }
}
