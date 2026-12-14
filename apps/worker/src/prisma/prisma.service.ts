import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

/**
 * Mirrors apps/api/src/prisma/prisma.service.ts — the worker talks to the
 * same one database directly (ARCHITECTURE.md §6), it just runs queued jobs
 * instead of HTTP requests.
 * `User.passwordHash` is omitted from every result there and here.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
      omit: { user: { passwordHash: true } },
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
