import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

/**
 * A single, standard Prisma client for this deployment's one database
 * (ARCHITECTURE.md §6) — instantiated once and reused for the process
 * lifetime via normal NestJS DI. No per-tenant resolution, no client cache.
 *
 * `User.passwordHash` is left out of every query result, including nested
 * `include: { user: true }` and transactions, so a response can't leak it.
 * The generated types still list the field, but it reads as `undefined` unless
 * the query opts in with `omit: { passwordHash: false }`; only
 * `UserService.findByEmailForLogin` should do that.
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
