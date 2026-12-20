import { Injectable } from '@nestjs/common';
import { businessRule, forbidden, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { todayIn, ymd } from '../campaigns/campaign-rules';
import { notify } from '../notifications/notify';
import * as D from './social.dto';
import { socialSettings } from './social-posts.service';

const DAY_MS = 86_400_000;
const daysBetween = (fromYmd: string, toYmd: string) =>
  Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / DAY_MS);

/**
 * Organization-wide social settings: approval, the late window and retries; the festival calendar; and
 * compliance rules. Changing them needs social:manage with company or organization scope, and every change
 * is audited.
 */
@Injectable()
export class SocialSettingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  settings(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) => socialSettings(tx, ctx.organizationId));
  }

  saveSettings(ctx: TenantContext, dto: D.SocialSettingsDto, expectedVersion?: number) {
    this.mayConfigure(ctx);
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM social_settings WHERE organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const before = await socialSettings(tx, ctx.organizationId);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      const data = {
        postApproval: dto.postApproval,
        latePublishMinutes: dto.latePublishMinutes,
        publishMaxAttempts: dto.publishMaxAttempts,
        updatedById: ctx.membershipId,
      };
      const saved = await tx.socialSettings.upsert({
        where: { organizationId: ctx.organizationId },
        create: { organizationId: ctx.organizationId, ...data, version: 1 },
        update: { ...data, version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'social_settings.updated',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: {
          postApproval: before.postApproval,
          latePublishMinutes: before.latePublishMinutes,
          publishMaxAttempts: before.publishMaxAttempts,
        },
        after: {
          postApproval: saved.postApproval,
          latePublishMinutes: saved.latePublishMinutes,
          publishMaxAttempts: saved.publishMaxAttempts,
        },
      });
      return saved;
    });
  }

  festivals(ctx: TenantContext, year?: number) {
    return this.db.tenant(ctx, (tx) =>
      tx.festivalDay.findMany({
        where: { organizationId: ctx.organizationId, ...(year ? { year } : {}) },
        include: {
          confirmedBy: { select: { id: true, user: { select: { fullName: true } } } },
          posts: { where: { status: { notIn: ['CANCELLED', 'DRAFT'] } }, select: { id: true, status: true } },
        },
        orderBy: [{ date: 'asc' }, { name: 'asc' }],
      }),
    );
  }

  /**
   * Saves one year's festivals. Each date entered is confirmed by the person saving it (dates are never
   * guessed). Festivals left out are removed unless a post refers to them.
   */
  saveFestivals(ctx: TenantContext, dto: D.FestivalsDto) {
    this.mayConfigure(ctx);
    const names = dto.items.map((i) => i.name.toLowerCase());
    if (new Set(names).size !== names.length) throw businessRule('DUPLICATE_FESTIVAL', 'Each festival may appear once a year');
    for (const i of dto.items) {
      if (Number(i.date.slice(0, 4)) !== dto.year) throw businessRule('WRONG_YEAR', `${i.name}: the date must be in ${dto.year}`);
      if (Number.isNaN(Date.parse(`${i.date}T00:00:00Z`)) || new Date(`${i.date}T00:00:00Z`).toISOString().slice(0, 10) !== i.date)
        throw businessRule('INVALID_DATE', `${i.name}: not a real date`);
    }
    return this.db
      .tenant(ctx, async (tx) => {
        const before = await tx.festivalDay.findMany({
          where: { organizationId: ctx.organizationId, year: dto.year },
          include: { _count: { select: { posts: true } } },
        });
        for (const left of before.filter((b) => !names.includes(b.name.toLowerCase()))) {
          if (left._count.posts) throw businessRule('FESTIVAL_IN_USE', `${left.name} has posts; keep it in the list`);
          await tx.festivalDay.delete({ where: { id: left.id } });
        }
        for (const i of dto.items) {
          const existing = before.find((b) => b.name.toLowerCase() === i.name.toLowerCase());
          const date = new Date(`${i.date}T00:00:00Z`);
          const reminderDays = i.reminderDays ?? 14;
          if (!existing) {
            await tx.festivalDay.create({
              data: {
                organizationId: ctx.organizationId,
                name: i.name,
                date,
                year: dto.year,
                reminderDays,
                confirmedById: ctx.membershipId,
                confirmedAt: new Date(),
              },
            });
          } else if (ymd(existing.date) !== i.date || existing.reminderDays !== reminderDays) {
            await tx.festivalDay.update({
              where: { id: existing.id },
              data: {
                date,
                reminderDays,
                confirmedById: ctx.membershipId,
                confirmedAt: new Date(),
                // A new date gets its own reminder.
                ...(ymd(existing.date) !== i.date ? { remindedAt: null } : {}),
              },
            });
          }
        }
        await this.audit.record(tx, ctx, {
          action: 'festivals.updated',
          entityType: 'organization',
          entityId: ctx.organizationId,
          before: before.map((b) => ({ name: b.name, date: ymd(b.date), reminderDays: b.reminderDays })),
          after: { year: dto.year, items: dto.items },
        });
        return tx.festivalDay.findMany({
          where: { organizationId: ctx.organizationId, year: dto.year },
          orderBy: [{ date: 'asc' }, { name: 'asc' }],
        });
      })
      .then(() => this.festivals(ctx, dto.year));
  }

  complianceRules(ctx: TenantContext) {
    return this.db.tenant(ctx, (tx) =>
      tx.complianceRule.findMany({
        where: { organizationId: ctx.organizationId },
        include: { project: { select: { id: true, name: true } } },
        orderBy: [{ active: 'desc' }, { id: 'asc' }],
      }),
    );
  }

  /** Adds and changes rules; rules left out are switched off (kept for the record). */
  saveComplianceRules(ctx: TenantContext, dto: D.ComplianceRulesDto) {
    this.mayConfigure(ctx);
    return this.db
      .tenant(ctx, async (tx) => {
        const before = await tx.complianceRule.findMany({ where: { organizationId: ctx.organizationId } });
        const projectIds = [...new Set(dto.items.map((i) => i.projectId).filter((p): p is string => !!p))];
        if (
          projectIds.length &&
          (await tx.project.count({ where: { organizationId: ctx.organizationId, id: { in: projectIds } } })) !== projectIds.length
        )
          throw businessRule('INVALID_PROJECT', 'A project was not found');
        const kept = new Set<string>();
        for (const i of dto.items) {
          if (i.id) {
            const r = before.find((b) => b.id === i.id);
            if (!r) throw businessRule('INVALID_RULE', 'A rule was not found');
            if (r.kind !== i.kind || (r.projectId ?? null) !== (i.projectId ?? null))
              throw businessRule('RULE_FIXED', 'A rule’s kind and project cannot change; add a new rule instead');
            kept.add(r.id);
            if (r.value !== i.value || r.active !== (i.active ?? true))
              await tx.complianceRule.update({ where: { id: r.id }, data: { value: i.value, active: i.active ?? true } });
          } else {
            const r = await tx.complianceRule.create({
              data: {
                organizationId: ctx.organizationId,
                projectId: i.projectId ?? null,
                kind: i.kind,
                value: i.value,
                active: i.active ?? true,
                createdById: ctx.membershipId,
              },
            });
            kept.add(r.id);
          }
        }
        for (const r of before.filter((b) => !kept.has(b.id) && b.active))
          await tx.complianceRule.update({ where: { id: r.id }, data: { active: false } });
        await this.audit.record(tx, ctx, {
          action: 'compliance_rules.updated',
          entityType: 'organization',
          entityId: ctx.organizationId,
          before: before.map(({ id, kind, value, projectId, active }) => ({ id, kind, value, projectId, active })),
          after: dto.items,
        });
      })
      .then(() => this.complianceRules(ctx));
  }

  /**
   * Daily: for each confirmed festival within its reminder days that has no post scheduled, a task and a
   * notice for the marketing managers (or, if there are none, the Owner). Each festival is reminded once.
   */
  async remindFestivals(now = new Date()) {
    let reminded = 0;
    const orgs = await this.db.global(
      (tx) =>
        tx.$queryRaw<
          { organization_id: string }[]
        >`SELECT * FROM organizations_with_festivals_due(${now.toISOString().slice(0, 10)}::date)`,
    );
    for (const { organization_id: organizationId } of orgs) {
      reminded += await this.db.tenant({ organizationId, userId: '' }, async (tx) => {
        const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
        const today = todayIn(org.timezone, now);
        const due = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM festival_days WHERE organization_id = ${organizationId}::uuid AND reminded_at IS NULL AND confirmed_at IS NOT NULL
            AND reminder_days > 0 FOR UPDATE SKIP LOCKED`;
        let n = 0;
        for (const { id } of due) {
          const f = await tx.festivalDay.findUniqueOrThrow({ where: { id } });
          const left = daysBetween(today, ymd(f.date)!);
          if (left < 0 || left > f.reminderDays) continue;
          const planned = await tx.socialPost.count({
            where: {
              organizationId,
              festivalId: f.id,
              status: { in: ['WAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTLY_PUBLISHED'] },
            },
          });
          await tx.festivalDay.update({ where: { id: f.id }, data: { remindedAt: now } });
          if (planned) continue;
          let people = (
            await tx.membership.findMany({
              where: { organizationId, status: 'ACTIVE', roles: { some: { role: { key: 'marketing_manager' } } } },
              select: { id: true },
            })
          ).map((m) => m.id);
          if (!people.length)
            people = (
              await tx.membership.findMany({
                where: { organizationId, status: 'ACTIVE', roles: { some: { role: { key: 'org_owner' } } } },
                select: { id: true },
              })
            ).map((m) => m.id);
          for (const memberId of people) {
            await tx.task.create({
              data: {
                organizationId,
                title: `Plan a ${f.name} post`,
                description: `${f.name} is on ${ymd(f.date)} (${left} day${left === 1 ? '' : 's'} away) and no post is scheduled for it yet.`,
                type: 'OTHER',
                priority: left <= 3 ? 'HIGH' : 'NORMAL',
                dueAt: new Date(Math.max(now.getTime(), Date.parse(`${ymd(f.date)}T00:00:00Z`) - 2 * DAY_MS)),
                assigneeId: memberId,
                origin: 'SYSTEM',
              },
            });
            await notify(tx, {
              organizationId,
              memberId,
              kind: 'social.festival_reminder',
              title: `${f.name} is in ${left} day${left === 1 ? '' : 's'} and has no post`,
              body: 'A task was added to plan one.',
              link: '/social',
              entityType: 'festival',
              entityId: f.id,
              dedupeKey: `festival:${f.id}:${ymd(f.date)}`,
            });
          }
          await this.audit.record(
            tx,
            { organizationId },
            { action: 'festival.reminded', entityType: 'festival', entityId: f.id, after: { name: f.name, date: ymd(f.date), people } },
            'SYSTEM',
          );
          n++;
        }
        return n;
      });
    }
    return { reminded };
  }

  private mayConfigure(ctx: TenantContext) {
    if (!ctx.permissions.has('social:manage') || !(ctx.scope === 'ORGANIZATION' || ctx.scope === 'COMPANY')) {
      throw forbidden('Changing social settings needs company-wide or organization-wide social access');
    }
  }
}
