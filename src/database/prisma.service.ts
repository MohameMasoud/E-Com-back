import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

const UNCONFIGURED_DATABASE_URL = 'postgresql://unconfigured:unconfigured@127.0.0.1:5432/saudi_store';

/**
 * Sole database access client for the entire platform.
 * Must NEVER be exported, copied, or imported by storefront/ or dashboard/.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({
      datasources: {
        db: {
          url: process.env.DATABASE_URL?.trim() || UNCONFIGURED_DATABASE_URL,
        },
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.$disconnect();
    } catch {
      // Ignore disconnect errors when database was unreachable
    }
  }
}
