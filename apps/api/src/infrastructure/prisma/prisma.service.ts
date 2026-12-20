import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@reos/db';
import type { TenantContext } from '../../common/tenant-context';

export type Tx = Prisma.TransactionClient;

/**
 * The only way application code reaches the database.
 * Every unit of work runs in a transaction that first sets the RLS session
 * variables, so Postgres enforces tenant isolation even if a query forgets
 * its organizationId filter.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly client: PrismaClient;

  constructor(config: ConfigService) {
    this.client = new PrismaClient({ datasourceUrl: config.getOrThrow<string>('APP_DATABASE_URL') });
  }

  async onModuleInit() {
    await this.client.$connect();
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }

  /** Work inside one organization on behalf of a member. */
  tenant<T>(ctx: Pick<TenantContext, 'organizationId' | 'userId'>, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${ctx.organizationId}, true), set_config('app.user_id', ${ctx.userId}, true)`;
      return fn(tx);
    });
  }

  /**
   * A background job working inside one organization for nobody in particular (the notification email
   * job). Like tenant() with no user, and it may also read rows that are private to each member, such as
   * notifications (app.system_job). Never call it from a request.
   */
  systemJob<T>(organizationId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${organizationId}, true), set_config('app.system_job', 'on', true)`;
      return fn(tx);
    });
  }

  /** Work as a user without an active organization (login, organization switcher). */
  asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    });
  }

  /** Global tables only (users, refresh tokens, permissions). RLS-protected tables return no rows. */
  global<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => fn(tx));
  }

  /**
   * Bypasses RLS. Reserved for audited platform operations such as creating
   * an organization. Callers must write an audit record in the same transaction.
   */
  platform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.rls_bypass', 'on', true)`;
      return fn(tx);
    });
  }

  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }
}
