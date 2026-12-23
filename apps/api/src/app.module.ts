import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import type Redis from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { ProblemDetailsFilter } from './common/problem-details.filter';
import { validateEnv } from './config/env';
import { MailModule } from './infrastructure/mail/mailer';
import { PrismaModule } from './infrastructure/prisma/prisma.module';
import { REDIS, RedisModule } from './infrastructure/redis/redis.module';
import { AssignmentModule } from './modules/assignment/assignment.module';
import { AuditModule } from './modules/audit/audit.module';
import { SlaModule } from './modules/sla/sla.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthController } from './modules/health/health.controller';
import { InventoryModule } from './modules/inventory/inventory.module';
import { LeadsModule } from './modules/leads/leads.module';
import { MembersModule } from './modules/members/members.module';
import { IntakeModule } from './modules/intake/intake.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { AiModule } from './modules/ai/ai.module';
import { VisitsModule } from './modules/visits/visits.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PortalModule } from './modules/portal/portal.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { ScoringModule } from './modules/scoring/scoring.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { WorkflowsModule } from './modules/workflows/workflows.module';
import { VoiceModule } from './modules/voice/voice.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { PlatformModule } from './modules/platform/platform.module';
import { RolesModule } from './modules/roles/roles.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { SocialModule } from './modules/social/social.module';
import { BudgetsModule } from './modules/budgets/budgets.module';
import { PartnersModule } from './modules/partners/partners.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get('NODE_ENV') === 'test' ? 'silent' : 'info',
          genReqId: (req, res) => {
            const id = (req.headers['x-request-id'] as string | undefined) ?? randomUUID();
            res.setHeader('x-request-id', id);
            return id;
          },
          // Never log credentials, tokens or cookies.
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]', 'res.headers["set-cookie"]'],
          transport: config.get('NODE_ENV') === 'development' ? { target: 'pino-pretty' } : undefined,
        },
      }),
    }),
    RedisModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }],
        storage: new ThrottlerStorageRedisService(redis),
      }),
    }),
    PrismaModule,
    MailModule,
    AuditModule,
    NotificationsModule,
    ApprovalsModule,
    CampaignsModule,
    SocialModule,
    BudgetsModule,
    AuthModule,
    OrganizationModule,
    MembersModule,
    RolesModule,
    PlatformModule,
    InventoryModule,
    LeadsModule,
    TasksModule,
    IntakeModule,
    MessagingModule,
    AiModule,
    VisitsModule,
    BookingsModule,
    PartnersModule,
    OnboardingModule,
    DocumentsModule,
    PaymentsModule,
    PortalModule,
    TicketsModule,
    AnalyticsModule,
    AssistantModule,
    ScoringModule,
    WorkflowsModule,
    VoiceModule,
    AssignmentModule,
    SlaModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}
