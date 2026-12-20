import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { ApprovalLimits, type RuleSnapshot } from '../src/modules/approvals/approval-limits';
import { AuditService } from '../src/modules/audit/audit.service';
import { submittedAt } from '../src/modules/intake/meta/meta-leads.service';
import { enterLead } from '../src/modules/leads/lead-entry';
import { TouchBackfillService } from '../src/modules/leads/touch-backfill.service';
import { EMAIL_MAX_ATTEMPTS, NotificationEmailService } from '../src/modules/notifications/notification-email.service';
import { notify } from '../src/modules/notifications/notify';
import { SlaService } from '../src/modules/sla/sla.service';
import { WorkflowEngine } from '../src/modules/workflows/engine.service';
import { inventory, PRICE } from './booking-fixture';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

/**
 * Marketing foundation (Milestone M0): in-app notifications with an email outbox (ADR 0031), approval
 * limits by role with rule snapshots (ADR 0032), lead touches (ADR 0033) and the new domain events.
 */
const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `93${String(10_000_000 + ++seq * 7919 + (Date.now() % 997) * 13).slice(-8)}`;
const ip = () => `198.19.${(++seq % 200) + 1}.${(seq % 250) + 1}`;
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

type Member = { membershipId: string; token: string };

describe('Marketing foundation (M0)', () => {
  let t: TestApp;
  let db: PrismaService;
  let emails: NotificationEmailService;
  let limits: ApprovalLimits;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  const m: Record<string, Member> = {};
  let roleId: Record<string, string>;
  let projectId: string;

  const get = (path: string, token: string) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const put = (path: string, token: string, body: Record<string, unknown>) => t.http().put(`${api}${path}`).auth(token, bearer).send(body);

  async function source(token = org.token, body: Record<string, unknown> = {}) {
    const res = await post('/intake-sources', token, { name: `Form ${++seq}`, kind: 'API', channel: 'WEBSITE', ...body }).expect(201);
    return { key: res.body.key as string, id: res.body.data.id as string };
  }
  async function capture(key: string, body: Record<string, unknown>) {
    const r = await t.http().post(`${api}/ingest/leads`).set('X-Forwarded-For', ip()).set('X-Api-Key', key).send(body).expect(202);
    return r.body as { reference?: string };
  }
  const leadByPhone = (p: string) =>
    ownerTx(
      t,
      async (tx) => (await tx.lead.findFirstOrThrow({ where: { contact: { phone: { endsWith: p } }, organizationId: org.org.id } })).id,
    );
  const touchesOf = (leadId: string) =>
    ownerTx(t, (tx) => tx.leadTouch.findMany({ where: { leadId }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }));

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    db = t.app.get(PrismaService);
    emails = t.app.get(NotificationEmailService);
    limits = t.app.get(ApprovalLimits);
    org = await newOrg(t, 'mkt');
    other = await newOrg(t, 'mkt-other');
    for (const [name, role] of [
      ['admin', 'org_admin'],
      ['head', 'sales_head'],
      ['manager', 'sales_manager'],
      ['exec1', 'sales_executive'],
      ['exec2', 'sales_executive'],
      ['marketing', 'marketing_manager'],
      ['finance', 'finance'],
    ]) {
      m[name] = await addMember(t, org.token, 'mkt', [role], `${name}@mkt.test`);
    }
    m.otherExec = await addMember(t, other.token, 'mkt-other', ['sales_executive'], 'exec@mkt-other.test');
    await t
      .http()
      .patch(`${api}/organization`)
      .auth(org.token, bearer)
      .send({ workdayStartMinute: 0, workdayEndMinute: 1440, slaResponseMinutes: 30, slaEscalateMinutes: 30 })
      .expect(200);
    const roles = (await get('/roles', org.token).expect(200)).body.data as { id: string; key: string }[];
    roleId = Object.fromEntries(roles.map((r) => [r.key, r.id]));
    const co = await post('/companies', org.token, { name: 'Mkt Co' }).expect(201);
    projectId = (await post('/projects', org.token, { companyId: co.body.data.id, name: 'Harbour View', city: 'Pune' }).expect(201)).body
      .data.id as string;
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  // ─── Notifications ─────────────────────────────────────────────────────────

  describe('notifications', () => {
    const notices = async (token: string, q = '') => (await get(`/notifications${q}`, token).expect(200)).body;
    const unread = async (token: string) => (await get('/notifications/unread-count', token).expect(200)).body.data.count as number;
    const write = (memberId: string, key: string, extra: Partial<Parameters<typeof notify>[1]> = {}) =>
      db.tenant({ organizationId: org.org.id, userId: '' }, (tx) =>
        notify(tx, {
          organizationId: org.org.id,
          memberId,
          kind: 'test.notice',
          title: `Notice ${key}`,
          body: 'Body',
          link: '/tasks',
          dedupeKey: key,
          ...extra,
        }),
      );
    const emailRow = (notificationId: string) =>
      ownerTx(t, (tx) =>
        tx.notificationEmail.findUniqueOrThrow({
          where: { organizationId_notificationId: { organizationId: org.org.id, notificationId } },
        }),
      );

    afterEach(() => jest.restoreAllMocks());
    /** Sends whatever earlier tests left waiting, so each email test sees only its own. */
    const flush = () => emails.run(inMinutes(100_000));
    const callsFor = (send: jest.SpyInstance, title: string) =>
      send.mock.calls.filter((c) => (c[0] as { subject: string }).subject === title).length;

    it('turns SLA escalations into in-app notices with an email each, once per step', async () => {
      const { key } = await source(org.token, { ownerId: m.exec1.membershipId });
      const p = phone();
      await capture(key, { name: 'Late Caller', phone: p });
      const leadId = await leadByPhone(p);
      const sla = t.app.get(SlaService);
      const before = t.mail.sent.length;
      const r = await sla.sweep(inMinutes(31));
      expect(r.emails).toBeGreaterThanOrEqual(1);
      const mine = (await notices(m.exec1.token)).data.filter((n: { entity: { id: string } | null }) => n.entity?.id === leadId);
      expect(mine).toEqual([
        expect.objectContaining({
          kind: 'sla.owner_reminded',
          title: 'Overdue: first call to Late Caller',
          link: `/leads/${leadId}`,
          readAt: null,
          entity: { type: 'lead', id: leadId },
        }),
      ]);
      const sent = t.mail.sent.slice(before).filter((x) => x.text.includes(leadId));
      expect(sent.map((x) => x.to)).toEqual(['exec1@mkt.test']);
      expect(sent[0].text).toContain(`/leads/${leadId}`);
      expect((await emailRow(mine[0].id)).status).toBe('SENT');
      // The same moment again adds no notice and no email.
      await sla.sweep(inMinutes(31));
      const again = (await notices(m.exec1.token)).data.filter((n: { entity: { id: string } | null }) => n.entity?.id === leadId);
      expect(again).toHaveLength(1);
      expect(t.mail.sent.slice(before).filter((x) => x.text.includes(leadId))).toHaveLength(1);
      // The next step alerts managers with their own notices.
      await sla.sweep(inMinutes(62));
      const leaders = await ownerTx(t, (tx) => tx.notification.findMany({ where: { entityId: leadId, kind: 'sla.managers_alerted' } }));
      expect(leaders.length).toBeGreaterThan(0);
      expect(leaders.map((n) => n.memberId)).not.toContain(m.exec1.membershipId);
    });

    it('writes one notice per key and person, even when called many times at once', async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => write(m.exec2.membershipId, 'same-key')));
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(results.filter((r) => r.emailId)).toHaveLength(1);
      const rows = await ownerTx(t, (tx) => tx.notification.findMany({ where: { memberId: m.exec2.membershipId, dedupeKey: 'same-key' } }));
      expect(rows).toHaveLength(1);
      expect(await ownerTx(t, (tx) => tx.notificationEmail.count({ where: { notificationId: rows[0].id } }))).toBe(1);
      // Another person may get a notice with the same key.
      expect((await write(m.manager.membershipId, 'same-key')).created).toBe(true);
    });

    it('lists only the member’s own notices, newest first, with an unread filter and paging', async () => {
      const unreadBefore = await unread(m.head.token);
      for (let i = 0; i < 3; i++) await write(m.head.membershipId, `page-${i}`, { email: false });
      await write(m.manager.membershipId, 'not-for-head', { email: false });
      const all = await notices(m.head.token);
      expect(all.data.map((n: { title: string }) => n.title).slice(0, 3)).toEqual(['Notice page-2', 'Notice page-1', 'Notice page-0']);
      expect(all.data.map((n: { title: string }) => n.title)).not.toContain('Notice not-for-head');
      const first = await notices(m.head.token, '?limit=2');
      expect(first.data).toHaveLength(2);
      expect(first.page.hasMore).toBe(true);
      const second = await notices(m.head.token, `?limit=2&cursor=${first.page.nextCursor}`);
      expect(second.data[0].title).toBe('Notice page-0');
      expect(await unread(m.head.token)).toBe(unreadBefore + 3);
      await get('/notifications?unread=maybe', m.head.token).expect(400);
      await get('/notifications?limit=500', m.head.token).expect(400);
    });

    it('marks one notice or all of them read, and keeps the first read time', async () => {
      const a = await write(m.finance.membershipId, 'read-a', { email: false });
      await write(m.finance.membershipId, 'read-b', { email: false });
      expect(await unread(m.finance.token)).toBe(2);
      const r1 = (await post(`/notifications/${a.notificationId}/read`, m.finance.token).expect(200)).body.data;
      expect(r1.readAt).not.toBeNull();
      const r2 = (await post(`/notifications/${a.notificationId}/read`, m.finance.token).expect(200)).body.data;
      expect(r2.readAt).toBe(r1.readAt);
      expect(await unread(m.finance.token)).toBe(1);
      expect((await notices(m.finance.token, '?unread=true')).data.map((n: { title: string }) => n.title)).toEqual(['Notice read-b']);
      expect((await post('/notifications/read-all', m.finance.token).expect(200)).body.data.marked).toBe(1);
      expect(await unread(m.finance.token)).toBe(0);
      await post('/notifications/not-a-uuid/read', m.finance.token).expect(400);
    });

    it('never shows or marks another member’s notice: it is not found', async () => {
      const theirs = await write(m.manager.membershipId, 'private-1', { email: false });
      await post(`/notifications/${theirs.notificationId}/read`, m.exec1.token).expect(404);
      await post(`/notifications/${theirs.notificationId}/read`, org.token).expect(404);
      const row = await ownerTx(t, (tx) => tx.notification.findUniqueOrThrow({ where: { id: theirs.notificationId! } }));
      expect(row.readAt).toBeNull();
      // Row-level security hides it even from a query that forgets the member filter.
      const ownerId = (await ownerTx(t, (tx) => tx.membership.findUniqueOrThrow({ where: { id: org.ownerMembershipId } }))).userId;
      const seen = await db.tenant({ organizationId: org.org.id, userId: ownerId }, (tx) =>
        tx.notification.findMany({ where: { id: theirs.notificationId! } }),
      );
      expect(seen).toHaveLength(0);
      const managerUser = (await ownerTx(t, (tx) => tx.membership.findUniqueOrThrow({ where: { id: m.manager.membershipId } }))).userId;
      const own = await db.tenant({ organizationId: org.org.id, userId: managerUser }, (tx) =>
        tx.notification.findMany({ where: { id: theirs.notificationId! } }),
      );
      expect(own).toHaveLength(1);
      // A member's request cannot mark it either: the update policy allows only their own rows.
      const marked = await db.tenant({ organizationId: org.org.id, userId: ownerId }, (tx) =>
        tx.notification.updateMany({ where: { id: theirs.notificationId! }, data: { readAt: new Date() } }),
      );
      expect(marked.count).toBe(0);
    });

    it('keeps each organization’s notices apart', async () => {
      await write(m.exec1.membershipId, 'iso-1', { email: false });
      const theirs = (await notices(m.otherExec.token)).data;
      expect(theirs).toEqual([]);
      expect(await unread(m.otherExec.token)).toBe(0);
      const mine = (await notices(m.exec1.token)).data[0];
      await post(`/notifications/${mine.id}/read`, m.otherExec.token).expect(404);
      // A notice for a member of another organization cannot be written from this one.
      await expect(
        db.tenant({ organizationId: org.org.id, userId: '' }, (tx) =>
          notify(tx, { organizationId: other.org.id, memberId: m.otherExec.membershipId, kind: 'x', title: 'x', dedupeKey: 'cross' }),
        ),
      ).rejects.toThrow();
    });

    it('needs a signed-in member', async () => {
      await t.http().get(`${api}/notifications`).expect(401);
      await t.http().get(`${api}/notifications/unread-count`).expect(401);
      await t.http().post(`${api}/notifications/read-all`).expect(401);
    });

    it('retries a failed email after 1, 5, 15 and 15 minutes, then marks it failed, never sending twice', async () => {
      await flush();
      const n = await write(m.exec2.membershipId, 'retry-1');
      const send = jest.spyOn(t.mail, 'send').mockRejectedValue(new Error('SMTP down'));
      let now = new Date();
      const waits = [1, 5, 15, 15];
      for (let i = 0; i < EMAIL_MAX_ATTEMPTS; i++) {
        await emails.run(now);
        const row = await emailRow(n.notificationId!);
        expect(row.attempts).toBe(i + 1);
        if (i < waits.length) {
          expect(row).toMatchObject({ status: 'WAITING', lastError: 'SMTP down' });
          expect(Math.round((row.nextAttemptAt.getTime() - now.getTime()) / 60_000)).toBe(waits[i]);
          // Not due yet: nothing is sent.
          await emails.run(new Date(now.getTime() + 30_000));
          expect(callsFor(send, 'Notice retry-1')).toBe(i + 1);
          now = new Date(row.nextAttemptAt.getTime() + 1000);
        } else {
          expect(row).toMatchObject({ status: 'FAILED', lastError: 'SMTP down', sentAt: null });
        }
      }
      expect(callsFor(send, 'Notice retry-1')).toBe(EMAIL_MAX_ATTEMPTS);
      await emails.run(inMinutes(600));
      expect(callsFor(send, 'Notice retry-1')).toBe(EMAIL_MAX_ATTEMPTS);
    });

    it('sends a retried email once it works, and only once', async () => {
      await flush();
      const n = await write(m.exec2.membershipId, 'retry-2');
      const send = jest.spyOn(t.mail, 'send').mockRejectedValueOnce(new Error('timeout'));
      await emails.run(new Date());
      expect((await emailRow(n.notificationId!)).status).toBe('WAITING');
      await emails.run(inMinutes(2));
      const row = await emailRow(n.notificationId!);
      expect(row).toMatchObject({ status: 'SENT', attempts: 2, lastError: null });
      expect(row.sentAt).not.toBeNull();
      await emails.run(inMinutes(30));
      expect(callsFor(send, 'Notice retry-2')).toBe(2);
    });

    it('never retries an email whose sending was interrupted', async () => {
      await flush();
      const n = await write(m.exec2.membershipId, 'crash-1');
      // As if a worker claimed it and stopped before recording the result.
      await ownerTx(t, (tx) =>
        tx.notificationEmail.update({
          where: { organizationId_notificationId: { organizationId: org.org.id, notificationId: n.notificationId! } },
          data: { status: 'SENDING', attempts: 1, nextAttemptAt: inMinutes(-1) },
        }),
      );
      const send = jest.spyOn(t.mail, 'send');
      await emails.run(new Date());
      expect(send).not.toHaveBeenCalled();
      expect(await emailRow(n.notificationId!)).toMatchObject({ status: 'FAILED', lastError: expect.stringContaining('never sent twice') });
    });

    it('leaves a claimed email alone while its claim lasts', async () => {
      await flush();
      const n = await write(m.exec2.membershipId, 'lease-1');
      await ownerTx(t, (tx) =>
        tx.notificationEmail.update({
          where: { organizationId_notificationId: { organizationId: org.org.id, notificationId: n.notificationId! } },
          data: { status: 'SENDING', attempts: 1, nextAttemptAt: inMinutes(5) },
        }),
      );
      const send = jest.spyOn(t.mail, 'send');
      await emails.run(new Date());
      expect(send).not.toHaveBeenCalled();
      expect((await emailRow(n.notificationId!)).status).toBe('SENDING');
    });

    it('says when email is not connected instead of claiming it was sent', async () => {
      await flush();
      const n = await write(m.exec2.membershipId, 'log-1');
      jest.spyOn(t.mail, 'send').mockResolvedValue({ delivered: false });
      await emails.run(new Date());
      expect(await emailRow(n.notificationId!)).toMatchObject({
        status: 'SKIPPED',
        sentAt: null,
        lastError: expect.stringContaining('not connected'),
      });
    });

    it('does not email a member who is no longer active, but keeps the notice', async () => {
      const gone = await addMember(t, org.token, 'mkt', ['sales_executive'], 'gone@mkt.test');
      await flush();
      const n = await write(gone.membershipId, 'gone-1');
      await ownerTx(t, (tx) => tx.membership.update({ where: { id: gone.membershipId }, data: { status: 'DEACTIVATED' } }));
      const send = jest.spyOn(t.mail, 'send');
      await emails.run(new Date());
      expect(send).not.toHaveBeenCalled();
      expect(await emailRow(n.notificationId!)).toMatchObject({ status: 'SKIPPED', lastError: 'The member is not active' });
    });

    it('lets the database refuse changes the app must never make', async () => {
      const n = await write(m.exec2.membershipId, 'db-1', { email: false });
      const app = (sql: string) => db.tenant({ organizationId: org.org.id, userId: '' }, (tx) => tx.$executeRawUnsafe(sql));
      await expect(app(`UPDATE notifications SET title = 'changed' WHERE id = '${n.notificationId}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`DELETE FROM notifications WHERE id = '${n.notificationId}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`DELETE FROM notification_emails`)).rejects.toThrow(/permission denied/);
      await expect(
        ownerTx(t, (tx) => tx.notification.update({ where: { id: n.notificationId! }, data: { link: 'https://evil.example' } })),
      ).rejects.toThrow(/notifications_text/);
    });
  });

  // ─── Approval limits ───────────────────────────────────────────────────────

  describe('approval limits', () => {
    const rules = async (token = org.token) => (await get('/approval-rules', token).expect(200)).body.data;
    const setBudget = (limits: { roleId: string; maxAmountMinor: string | null }[], token = org.token) =>
      put('/approval-rules/budget', token, { limits });
    const check = (memberId: string, amount: bigint, extra: Partial<Parameters<ApprovalLimits['check']>[1]> = {}) =>
      db.tenant({ organizationId: org.org.id, userId: '' }, (tx) =>
        limits.check(tx, { organizationId: org.org.id, action: 'budget', memberId, amountMinor: amount, currency: 'INR', ...extra }),
      );
    const snapshot = () => db.tenant({ organizationId: org.org.id, userId: '' }, (tx) => limits.snapshot(tx, org.org.id, 'budget'));

    it('starts with no limits: only the Owner may approve', async () => {
      const r = await rules();
      expect(r).toEqual([{ action: 'budget', label: 'Campaign budgets', currency: 'INR', ownerUnlimited: true, rules: [] }]);
      expect(await check(org.ownerMembershipId, 10n ** 12n)).toMatchObject({
        allowed: true,
        basis: { roleKey: 'org_owner', ruleId: null, maxAmountMinor: null },
      });
      expect(await check(m.marketing.membershipId, 1n)).toMatchObject({ allowed: false, code: 'NO_LIMIT' });
    });

    it('sets limits per role as version 1, audited', async () => {
      const r = (
        await setBudget([
          { roleId: roleId.marketing_manager, maxAmountMinor: '5000000' },
          { roleId: roleId.org_admin, maxAmountMinor: '50000000' },
        ]).expect(200)
      ).body.data;
      expect(r.rules).toHaveLength(2);
      expect(r.rules.find((x: { role: { key: string } }) => x.role.key === 'marketing_manager')).toMatchObject({
        maxAmountMinor: '5000000',
        currency: 'INR',
        version: 1,
      });
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirstOrThrow({ where: { organizationId: org.org.id, action: 'approval_rules.updated' } }),
      );
      const ownerUser = await ownerTx(t, (tx) => tx.membership.findUniqueOrThrow({ where: { id: org.ownerMembershipId } }));
      expect(audit).toMatchObject({ actorType: 'USER', actorId: ownerUser.userId });
      expect(await check(m.marketing.membershipId, 5_000_000n)).toMatchObject({
        allowed: true,
        basis: { roleKey: 'marketing_manager', version: 1, maxAmountMinor: '5000000' },
      });
      expect(await check(m.marketing.membershipId, 5_000_001n)).toMatchObject({ allowed: false, code: 'OVER_LIMIT' });
    });

    it('makes a change a new version and keeps the old one, retired', async () => {
      const r = (
        await setBudget([
          { roleId: roleId.marketing_manager, maxAmountMinor: '2000000' },
          { roleId: roleId.org_admin, maxAmountMinor: '50000000' },
        ]).expect(200)
      ).body.data;
      const byKey = (k: string) => r.rules.find((x: { role: { key: string } }) => x.role.key === k);
      expect(byKey('marketing_manager')).toMatchObject({ version: 2, maxAmountMinor: '2000000' });
      expect(byKey('org_admin')).toMatchObject({ version: 1 });
      const history = await ownerTx(t, (tx) =>
        tx.approvalRule.findMany({ where: { organizationId: org.org.id, roleId: roleId.marketing_manager }, orderBy: { version: 'asc' } }),
      );
      expect(history.map((h) => [h.version, h.active, h.maxAmountMinor, !!h.retiredAt])).toEqual([
        [1, false, 5_000_000n, true],
        [2, true, 2_000_000n, false],
      ]);
      // The same set again changes nothing and is not audited again.
      const audits = () =>
        ownerTx(t, (tx) => tx.auditLog.count({ where: { organizationId: org.org.id, action: 'approval_rules.updated' } }));
      const n = await audits();
      await setBudget([
        { roleId: roleId.marketing_manager, maxAmountMinor: '2000000' },
        { roleId: roleId.org_admin, maxAmountMinor: '50000000' },
      ]).expect(200);
      expect(await audits()).toBe(n);
    });

    it('takes away a role’s limit when it is left out, and allows no limit (null)', async () => {
      const r = (await setBudget([{ roleId: roleId.org_admin, maxAmountMinor: null }]).expect(200)).body.data;
      expect(r.rules).toEqual([
        expect.objectContaining({ role: expect.objectContaining({ key: 'org_admin' }), maxAmountMinor: null, version: 2 }),
      ]);
      expect(await check(m.marketing.membershipId, 1n)).toMatchObject({ allowed: false, code: 'NO_LIMIT' });
      expect(await check(m.admin.membershipId, 10n ** 15n)).toMatchObject({ allowed: true, basis: { maxAmountMinor: null } });
    });

    it('refuses limits that make no sense', async () => {
      const code = async (body: Record<string, unknown>, status: number) =>
        (await put('/approval-rules/budget', org.token, body).expect(status)).body.code;
      expect(await code({ limits: [{ roleId: roleId.org_owner, maxAmountMinor: '1' }] }, 422)).toBe('OWNER_ALWAYS_UNLIMITED');
      expect(await code({ limits: [{ roleId: '01900000-0000-7000-8000-000000000000', maxAmountMinor: '1' }] }, 422)).toBe('UNKNOWN_ROLE');
      const theirRole = (await get('/roles', other.token).expect(200)).body.data.find((r: { key: string }) => r.key === 'finance').id;
      expect(await code({ limits: [{ roleId: theirRole, maxAmountMinor: '1' }] }, 422)).toBe('UNKNOWN_ROLE');
      expect(
        await code(
          {
            limits: [
              { roleId: roleId.finance, maxAmountMinor: '1' },
              { roleId: roleId.finance, maxAmountMinor: '2' },
            ],
          },
          422,
        ),
      ).toBe('DUPLICATE_ROLE');
      for (const bad of ['-1', '1.5', '01', 'abc', '99999999999999999', 5]) {
        await put('/approval-rules/budget', org.token, { limits: [{ roleId: roleId.finance, maxAmountMinor: bad }] }).expect(400);
      }
      await put('/approval-rules/budget', org.token, { limits: [{ roleId: roleId.finance }] }).expect(400);
      await put('/approval-rules/budget', org.token, { limits: 'all' }).expect(400);
      await put('/approval-rules/budget', org.token, { limits: [], extra: true }).expect(400);
      await put('/approval-rules/refund', org.token, { limits: [] }).expect(404);
    });

    it('uses the widest of a member’s roles, and never lets the requester decide', async () => {
      await setBudget([
        { roleId: roleId.marketing_manager, maxAmountMinor: '1000000' },
        { roleId: roleId.finance, maxAmountMinor: '3000000' },
      ]).expect(200);
      const both = await addMember(t, org.token, 'mkt', ['marketing_manager', 'finance'], 'both@mkt.test');
      expect(await check(both.membershipId, 2_500_000n)).toMatchObject({
        allowed: true,
        basis: { roleKey: 'finance', maxAmountMinor: '3000000' },
      });
      expect(await check(both.membershipId, 2_500_000n, { requestedById: both.membershipId })).toMatchObject({
        allowed: false,
        code: 'SELF_APPROVAL',
      });
      expect(await check(org.ownerMembershipId, 1n, { requestedById: org.ownerMembershipId })).toMatchObject({
        allowed: false,
        code: 'SELF_APPROVAL',
      });
      // Limits are in the organization's currency; another currency is never covered.
      expect(await check(both.membershipId, 1n, { currency: 'USD' })).toMatchObject({ allowed: false, code: 'NO_LIMIT' });
      await ownerTx(t, (tx) => tx.membership.update({ where: { id: both.membershipId }, data: { status: 'DEACTIVATED' } }));
      expect(await check(both.membershipId, 1n)).toMatchObject({ allowed: false, code: 'MEMBER_INACTIVE' });
    });

    it('applies the stricter of the limit when requested and the limit now', async () => {
      await setBudget([{ roleId: roleId.marketing_manager, maxAmountMinor: '5000000' }]).expect(200);
      const atRequest: RuleSnapshot = JSON.parse(JSON.stringify(await snapshot()));
      expect(atRequest.rules).toEqual([
        expect.objectContaining({ roleKey: 'marketing_manager', maxAmountMinor: '5000000', currency: 'INR' }),
      ]);
      // Lowered while the request waits: the lower limit applies.
      await setBudget([{ roleId: roleId.marketing_manager, maxAmountMinor: '2000000' }]).expect(200);
      expect(await check(m.marketing.membershipId, 3_000_000n, { snapshot: atRequest })).toMatchObject({
        allowed: false,
        code: 'OVER_LIMIT',
      });
      // Raised while it waits: the limit it was sent under still applies.
      await setBudget([{ roleId: roleId.marketing_manager, maxAmountMinor: '10000000' }]).expect(200);
      expect(await check(m.marketing.membershipId, 8_000_000n, { snapshot: atRequest })).toMatchObject({
        allowed: false,
        code: 'OVER_LIMIT_AT_REQUEST',
      });
      // Within both, the decision records today's rule and the one from the request.
      const ok = await check(m.marketing.membershipId, 4_000_000n, { snapshot: atRequest });
      expect(ok).toMatchObject({
        allowed: true,
        basis: { maxAmountMinor: '10000000' },
        atRequest: { maxAmountMinor: '5000000', version: atRequest.rules[0].version },
      });
      // A new request is sent under today's rules.
      expect(await check(m.marketing.membershipId, 8_000_000n, { snapshot: await snapshot() })).toMatchObject({ allowed: true });
      // A role with no rule when it was requested cannot decide it, even with one now.
      await setBudget([
        { roleId: roleId.marketing_manager, maxAmountMinor: '10000000' },
        { roleId: roleId.finance, maxAmountMinor: '10000000' },
      ]).expect(200);
      expect(await check(m.finance.membershipId, 1n, { snapshot: atRequest })).toMatchObject({
        allowed: false,
        code: 'OVER_LIMIT_AT_REQUEST',
      });
    });

    it('keeps one rule in force per role in the database, and rules unchanged once written', async () => {
      const active = await ownerTx(t, (tx) => tx.approvalRule.findFirstOrThrow({ where: { organizationId: org.org.id, active: true } }));
      await expect(
        ownerTx(t, (tx) =>
          tx.approvalRule.create({
            data: { organizationId: org.org.id, action: 'budget', roleId: active.roleId, maxAmountMinor: 1n, currency: 'INR', version: 99 },
          }),
        ),
      ).rejects.toThrow();
      const app = (sql: string) => db.tenant({ organizationId: org.org.id, userId: '' }, (tx) => tx.$executeRawUnsafe(sql));
      await expect(app(`UPDATE approval_rules SET max_amount_minor = 1 WHERE id = '${active.id}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`DELETE FROM approval_rules WHERE id = '${active.id}'`)).rejects.toThrow(/permission denied/);
      await expect(ownerTx(t, (tx) => tx.approvalRule.update({ where: { id: active.id }, data: { active: false } }))).rejects.toThrow(
        /approval_rules_retired/,
      );
    });

    it('keeps each organization’s limits apart', async () => {
      const theirs = await rules(other.token);
      expect(theirs[0].rules).toEqual([]);
      const theirOwner = await db.tenant({ organizationId: other.org.id, userId: '' }, (tx) =>
        limits.check(tx, {
          organizationId: other.org.id,
          action: 'budget',
          memberId: m.marketing.membershipId,
          amountMinor: 1n,
          currency: 'INR',
        }),
      );
      expect(theirOwner).toMatchObject({ allowed: false, code: 'MEMBER_INACTIVE' });
    });
  });

  // ─── Lead touches ──────────────────────────────────────────────────────────

  describe('lead touches', () => {
    let form: { key: string; id: string };
    beforeAll(async () => {
      form = await source(org.token, { ownerId: m.exec1.membershipId, projectId, campaign: 'Diwali form' });
    });
    const touches = async (leadId: string, token = org.token) => (await get(`/leads/${leadId}/touches`, token).expect(200)).body;

    it('records a touch for every captured lead, keyed by its intake, with UTM tags and page', async () => {
      const p = phone();
      const r = await capture(form.key, {
        name: 'Utm Buyer',
        phone: p,
        external_id: `ext-${p}`,
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'diwali-2026',
        utm_content: 'banner',
        utm_term: '2bhk pune',
        page_url: 'https://example.com/harbour?x=1',
      });
      const leadId = await leadByPhone(p);
      const rows = await touchesOf(leadId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: 'NEW_LEAD',
        source: 'WEBSITE',
        intakeSourceId: form.id,
        campaignText: 'diwali-2026',
        utmSource: 'google',
        utmMedium: 'cpc',
        utmCampaign: 'diwali-2026',
        utmContent: 'banner',
        utmTerm: '2bhk pune',
        landingPage: 'https://example.com/harbour?x=1',
        eventType: 'intake',
        isFirst: true,
        campaignId: null,
        adPlatform: null,
      });
      const intake = await ownerTx(t, (tx) => tx.leadIntake.findFirstOrThrow({ where: { externalRef: `ext-${p}` } }));
      expect(rows[0].eventId).toBe(intake.id);
      if (r.reference) expect(r.reference).toBe(intake.id);
      const created = await ownerTx(t, (tx) => tx.leadActivity.findFirstOrThrow({ where: { leadId, type: 'CREATED' } }));
      expect(rows[0].activityId).toBe(created.id);

      const view = await touches(leadId);
      expect(view.firstTouchId).toBe(rows[0].id);
      expect(view.lastTouchId).toBe(rows[0].id);
      expect(view.data[0]).toMatchObject({
        kind: 'NEW_LEAD',
        intakeSource: { id: form.id },
        campaign: { id: null, text: 'diwali-2026' },
        utm: { source: 'google', medium: 'cpc', campaign: 'diwali-2026' },
        ad: null,
        isFirst: true,
        mergedFromLeadId: null,
      });
      expect(JSON.stringify(view)).not.toContain(p);
    });

    it('adds nothing when the same submission is sent again', async () => {
      const p = phone();
      for (let i = 0; i < 3; i++) await capture(form.key, { name: 'Resend Buyer', phone: p, external_id: `resend-${p}` });
      expect(await touchesOf(await leadByPhone(p))).toHaveLength(1);
    });

    it('records a repeat inquiry as another touch and keeps the first touch', async () => {
      const p = phone();
      await capture(form.key, { name: 'Repeat Buyer', phone: p, utm_source: 'facebook' });
      const second = await source(org.token, { projectId, name: `Landing ${++seq}`, channel: 'LANDING_PAGE' });
      await capture(second.key, { name: 'Repeat Buyer', phone: p, utm_source: 'newsletter', utm_campaign: 'nov-mail' });
      const leadId = await leadByPhone(p);
      const rows = await touchesOf(leadId);
      expect(rows.map((r) => [r.kind, r.source, r.utmSource, r.isFirst])).toEqual([
        ['NEW_LEAD', 'WEBSITE', 'facebook', true],
        ['REPEAT_INQUIRY', 'LANDING_PAGE', 'newsletter', false],
      ]);
      const repeat = await ownerTx(t, (tx) => tx.leadActivity.findFirstOrThrow({ where: { leadId, type: 'REPEAT_INQUIRY' } }));
      expect(rows[1].activityId).toBe(repeat.id);
      const view = await touches(leadId);
      expect([view.firstTouchId, view.lastTouchId]).toEqual([rows[0].id, rows[1].id]);
      // The lead's own source and campaign never change.
      const lead = await ownerTx(t, (tx) => tx.lead.findUniqueOrThrow({ where: { id: leadId } }));
      expect(lead).toMatchObject({ source: 'WEBSITE', campaign: 'Diwali form' });
    });

    it('records manual entry and CSV import with their own event ids', async () => {
      const p = phone();
      const manual = (
        await post('/leads', m.exec1.token, {
          source: 'WALK_IN',
          campaign: 'Site board',
          projectId,
          contact: { fullName: 'Walk In', phone: p },
        }).expect(201)
      ).body.data.id as string;
      const [mt] = await touchesOf(manual);
      expect(mt).toMatchObject({
        kind: 'NEW_LEAD',
        source: 'WALK_IN',
        eventType: 'manual',
        campaignText: 'Site board',
        isFirst: true,
        intakeSourceId: null,
      });
      // The same person again for the same project: a repeat touch on the same lead.
      await post('/leads', m.exec1.token, { source: 'REFERRAL', projectId, contact: { fullName: 'Walk In', phone: p } }).expect(409);
      expect((await touchesOf(manual)).map((r) => r.kind)).toEqual(['NEW_LEAD', 'REPEAT_INQUIRY']);

      const q = phone();
      const imp = await t
        .http()
        .post(`${api}/leads/import`)
        .auth(m.marketing.token, bearer)
        .set('X-Forwarded-For', ip())
        .send({
          fileName: 'old.csv',
          defaults: { source: 'PORTAL_99ACRES', projectId, campaign: 'Q3 export' },
          rows: [{ name: 'Csv Buyer', phone: q }],
        })
        .expect(200);
      const [ct] = await touchesOf(await leadByPhone(q));
      expect(ct).toMatchObject({
        kind: 'NEW_LEAD',
        source: 'PORTAL_99ACRES',
        eventType: 'csv_import',
        eventId: `${imp.body.data.id}:1`,
        campaignText: 'Q3 export',
      });
    });

    it('adds no touch for notes or calls', async () => {
      const p = phone();
      await capture(form.key, { name: 'Quiet Buyer', phone: p });
      const leadId = await leadByPhone(p);
      await post(`/leads/${leadId}/activities`, m.exec1.token, { type: 'NOTE', body: 'Asked for brochure' }).expect(201);
      await post(`/leads/${leadId}/activities`, m.exec1.token, { type: 'CALL_LOGGED', outcome: 'CONNECTED' }).expect(201);
      expect(await touchesOf(leadId)).toHaveLength(1);
    });

    it('moves the first touch to an earlier inquiry that arrives late', async () => {
      const p = phone();
      await capture(form.key, { name: 'Late Ad Buyer', phone: p });
      const leadId = await leadByPhone(p);
      const metaSource = await source(org.token, { projectId, name: `Meta ${++seq}`, channel: 'META_ADS' });
      const audit = t.app.get(AuditService);
      const actor = { organizationId: org.org.id, membershipId: null };
      // A Meta lead submitted an hour ago, read only now after an outage.
      const earlier = inMinutes(-60);
      const entry = await db.tenant({ organizationId: org.org.id, userId: '' }, (tx) =>
        enterLead(tx, audit, actor, {
          contact: { fullName: 'Late Ad Buyer', phone: `+91${p}` },
          source: 'META_ADS',
          sourceDetail: 'Meta form',
          campaign: null,
          projectId,
          ownerId: null,
          origin: 'SYSTEM',
          attribution: { meta_leadgen_id: `lg-${p}`, meta_ad_id: 'ad-77', meta_form_id: 'form-5' },
          touch: { type: 'intake', id: `late-${p}`, occurredAt: earlier, intakeSourceId: metaSource.id },
        }),
      );
      expect(entry).toEqual({ kind: 'repeat', leadId });
      const rows = await touchesOf(leadId);
      expect(rows.map((r) => [r.source, r.isFirst])).toEqual([
        ['META_ADS', true],
        ['WEBSITE', false],
      ]);
      expect(rows[0]).toMatchObject({ adPlatform: 'META', externalAdId: 'ad-77', externalFormId: 'form-5', kind: 'REPEAT_INQUIRY' });
      expect(rows[0].occurredAt.getTime()).toBe(earlier.getTime());
      expect((await touches(leadId)).firstTouchId).toBe(rows[0].id);
    });

    it('reads Meta’s submission time, ignoring times in the future or unreadable', () => {
      const now = new Date('2026-12-20T10:00:00Z');
      expect(submittedAt('2026-12-20T08:30:00+0000', now)?.toISOString()).toBe('2026-12-20T08:30:00.000Z');
      expect(submittedAt('2026-12-20T14:00:00+0530', now)?.toISOString()).toBe('2026-12-20T08:30:00.000Z');
      expect(submittedAt(1797753600, now)?.toISOString()).toBe('2026-12-20T08:00:00.000Z');
      expect(submittedAt('2026-12-21T08:30:00+0000', now)).toBeUndefined();
      expect(submittedAt('yesterday', now)).toBeUndefined();
      expect(submittedAt(undefined, now)).toBeUndefined();
    });

    it('keeps exactly one first touch when inquiries for one lead arrive together', async () => {
      const p = phone();
      await capture(form.key, { name: 'Busy Buyer', phone: p });
      const leadId = await leadByPhone(p);
      const keys = await Promise.all([1, 2, 3, 4].map(() => source(org.token, { projectId, name: `Burst ${++seq}` })));
      await Promise.all(keys.map((k) => capture(k.key, { name: 'Busy Buyer', phone: p })));
      const rows = await touchesOf(leadId);
      expect(rows).toHaveLength(5);
      expect(rows.filter((r) => r.isFirst)).toHaveLength(1);
      expect(rows[0].isFirst).toBe(true);
    });

    it('shows touches only to people who can see the lead', async () => {
      const p = phone();
      await capture(form.key, { name: 'Scoped Buyer', phone: p });
      const leadId = await leadByPhone(p);
      await get(`/leads/${leadId}/touches`, m.exec1.token).expect(200);
      await get(`/leads/${leadId}/touches`, m.exec2.token).expect(404);
      await get(`/leads/${leadId}/touches`, other.token).expect(404);
      await get(`/leads/${leadId}/touches`, m.finance.token).expect(403);
      await get('/leads/not-a-uuid/touches', org.token).expect(400);
      await get('/leads/01900000-0000-7000-8000-000000000000/touches', org.token).expect(404);
    });

    it('lists a merged lead’s touches on the lead it was merged into', async () => {
      const [a, b] = [phone(), phone()];
      const keep = (
        await post('/leads', org.token, {
          source: 'WALK_IN',
          contact: { fullName: 'Same Person', phone: a, email: `same${a}@x.test` },
        }).expect(201)
      ).body.data.id as string;
      const gone = (
        await post('/leads', org.token, {
          source: 'REFERRAL',
          contact: { fullName: 'Same Person', phone: b, email: `same${a}@x.test` },
        }).expect(201)
      ).body.data.id as string;
      await post(`/leads/${keep}/merge`, org.token, { otherLeadId: gone }).expect(200);
      const view = await touches(keep);
      expect(view.data.map((x: { source: string; mergedFromLeadId: string | null }) => [x.source, x.mergedFromLeadId])).toEqual([
        ['WALK_IN', null],
        ['REFERRAL', gone],
      ]);
      expect(view.firstTouchId).toBe(view.data[0].id);
      // The merged lead keeps its own first touch.
      expect((await touchesOf(gone))[0].isFirst).toBe(true);
    });

    it('lets the database refuse a second first touch and any change to a touch', async () => {
      const p = phone();
      await capture(form.key, { name: 'Db Buyer', phone: p });
      const leadId = await leadByPhone(p);
      const [first] = await touchesOf(leadId);
      await expect(
        ownerTx(t, (tx) =>
          tx.leadTouch.create({
            data: {
              organizationId: org.org.id,
              leadId,
              contactId: first.contactId,
              occurredAt: new Date(),
              kind: 'IMPORTED',
              source: 'WEBSITE',
              eventType: 'timeline',
              eventId: `x-${p}`,
              isFirst: true,
            },
          }),
        ),
      ).rejects.toThrow();
      const app = (sql: string) => db.tenant({ organizationId: org.org.id, userId: '' }, (tx) => tx.$executeRawUnsafe(sql));
      await expect(app(`UPDATE lead_touches SET source = 'MANUAL' WHERE id = '${first.id}'`)).rejects.toThrow(/permission denied/);
      await expect(app(`DELETE FROM lead_touches WHERE id = '${first.id}'`)).rejects.toThrow(/permission denied/);
      // Another organization's tenant sees none of them.
      const seen = await db.tenant({ organizationId: other.org.id, userId: '' }, (tx) => tx.leadTouch.count({ where: { leadId } }));
      expect(seen).toBe(0);
    });

    describe('backfill of leads from before touches', () => {
      it('adds one imported touch per creation and repeat inquiry, never changing the leads, and can run again', async () => {
        const p = phone();
        await capture(form.key, {
          name: 'Old Buyer',
          phone: p,
          utm_source: 'google',
          utm_campaign: 'old-camp',
          page_url: 'https://example.com/old',
        });
        const landing = await source(org.token, { projectId, name: `Old landing ${++seq}`, channel: 'LANDING_PAGE' });
        await capture(landing.key, { name: 'Old Buyer', phone: p });
        const leadId = await leadByPhone(p);
        // As if these leads were entered before touches existed.
        await ownerTx(t, (tx) => tx.leadTouch.deleteMany({ where: { organizationId: org.org.id } }));
        const before = await ownerTx(t, (tx) => tx.lead.findMany({ where: { organizationId: org.org.id }, orderBy: { id: 'asc' } }));
        const activities = await ownerTx(t, (tx) => tx.leadActivity.count({ where: { organizationId: org.org.id } }));

        const backfill = t.app.get(TouchBackfillService);
        const r = await backfill.run(org.org.id);
        expect(r.leads).toBe(before.length);
        const expected = await ownerTx(t, (tx) =>
          tx.leadActivity.count({ where: { organizationId: org.org.id, type: { in: ['CREATED', 'REPEAT_INQUIRY'] } } }),
        );
        expect(r.touchesAdded).toBe(expected);

        const rows = await touchesOf(leadId);
        expect(rows.map((x) => [x.kind, x.source, x.eventType, x.isFirst])).toEqual([
          ['IMPORTED', 'WEBSITE', 'timeline', true],
          ['IMPORTED', 'LANDING_PAGE', 'timeline', false],
        ]);
        expect(rows[0]).toMatchObject({
          utmSource: 'google',
          utmCampaign: 'old-camp',
          landingPage: 'https://example.com/old',
          intakeSourceId: form.id,
        });
        expect(rows[1].intakeSourceId).toBe(landing.id);
        const created = await ownerTx(t, (tx) => tx.leadActivity.findFirstOrThrow({ where: { leadId, type: 'CREATED' } }));
        expect(rows[0]).toMatchObject({ eventId: created.id, activityId: created.id, occurredAt: created.createdAt });
        // Every lead has exactly one first touch.
        const firsts = await ownerTx(t, (tx) =>
          tx.leadTouch.groupBy({ by: ['leadId'], where: { organizationId: org.org.id, isFirst: true }, _count: true }),
        );
        expect(firsts).toHaveLength(before.length);

        // Leads, their campaign text and the timeline are untouched.
        const after = await ownerTx(t, (tx) => tx.lead.findMany({ where: { organizationId: org.org.id }, orderBy: { id: 'asc' } }));
        expect(after.map((l) => [l.id, l.campaign, l.source, l.version])).toEqual(
          before.map((l) => [l.id, l.campaign, l.source, l.version]),
        );
        expect(await ownerTx(t, (tx) => tx.leadActivity.count({ where: { organizationId: org.org.id } }))).toBe(activities);

        // A second run adds nothing.
        expect((await backfill.run(org.org.id)).touchesAdded).toBe(0);
        const audits = await ownerTx(t, (tx) =>
          tx.auditLog.findMany({ where: { organizationId: org.org.id, action: 'lead_touches.backfilled' } }),
        );
        expect(audits).toHaveLength(2);
        expect(audits[0]).toMatchObject({ actorType: 'SYSTEM', after: { leads: before.length, touchesAdded: expected } });
        // The other organization is not touched.
        expect(await ownerTx(t, (tx) => tx.leadTouch.count({ where: { organizationId: other.org.id } }))).toBe(0);
      });

      it('skips what new lead entry already recorded', async () => {
        const p = phone();
        await capture(form.key, { name: 'New Era Buyer', phone: p });
        const r = await t.app.get(TouchBackfillService).run(org.org.id);
        expect(r.touchesAdded).toBe(0);
        expect(await touchesOf(await leadByPhone(p))).toHaveLength(1);
      });
    });
  });

  // ─── Domain events ─────────────────────────────────────────────────────────

  describe('booking and payment events', () => {
    it('records booking.confirmed, payment.confirmed, booking.cancelled and refund.paid in the same transaction', async () => {
      // Accounts: organization-wide, approves bookings, prices and payments for the fixture.
      await post('/roles', org.token, {
        key: 'accounts',
        name: 'Accounts',
        scope: 'ORGANIZATION',
        permissions: [
          'lead:read',
          'booking:read',
          'booking:approve',
          'price:read',
          'price:approve',
          'project:read',
          'unit:read',
          'payment:read',
          'payment:record',
          'payment:approve',
        ],
      }).expect(201);
      const accounts = await addMember(t, org.token, 'mkt', ['accounts'], 'accounts@mkt.test');
      const inv = await inventory(t, org.token, accounts.token);
      const [unit] = await inv.units(1);
      const leadId = (
        await post('/leads', m.exec1.token, { source: 'WALK_IN', contact: { fullName: 'Event Buyer', phone: phone() } }).expect(201)
      ).body.data.id as string;
      const b = (await post(`/leads/${leadId}/bookings`, m.exec1.token, { unitId: unit, agreedPriceMinor: PRICE }).expect(201)).body.data;
      const events = (type: string) =>
        ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { organizationId: org.org.id, type }, orderBy: { occurredAt: 'asc' } }));
      expect(await events('booking.confirmed')).toHaveLength(0);
      await post(`/bookings/${b.id}/approve`, accounts.token).expect(200);
      const [confirmed] = await events('booking.confirmed');
      expect(confirmed).toMatchObject({
        leadId,
        entityType: 'booking',
        entityId: b.id,
        actorId: accounts.membershipId,
        data: { projectId: inv.projectId, unitId: unit, agreedPriceMinor: PRICE, currency: 'INR' },
      });

      const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
      await put(`/bookings/${b.id}/payment-plan`, m.exec1.token, {
        installments: [{ name: 'Full', dueDate: day(10), amountMinor: PRICE }],
      }).expect(200);
      await post(`/bookings/${b.id}/payment-plan/submit`, m.exec1.token).expect(200);
      await post(`/bookings/${b.id}/payment-plan/approve`, accounts.token).expect(200);
      const pay = (
        await post(`/bookings/${b.id}/payments`, m.exec1.token, {
          amountMinor: '1000000',
          receivedOn: day(0),
          method: 'BANK_TRANSFER',
          reference: `UTR${++seq}${Date.now() % 100000}`,
        }).expect(201)
      ).body.data;
      await post(`/payments/${pay.id}/confirm`, accounts.token).expect(200);
      expect(await events('payment.confirmed')).toEqual([
        expect.objectContaining({
          leadId,
          entityType: 'payment',
          entityId: pay.id,
          data: { bookingId: b.id, amountMinor: '1000000', currency: 'INR' },
        }),
      ]);

      await post(`/bookings/${b.id}/cancellation`, m.exec1.token, { reason: 'Loan refused' }).expect(200);
      await post(`/bookings/${b.id}/cancellation/approve`, accounts.token).expect(200);
      expect(await events('booking.cancelled')).toEqual([expect.objectContaining({ leadId, entityId: b.id })]);

      const refund = (await post(`/bookings/${b.id}/refunds`, m.exec1.token, { amountMinor: '1000000', reason: 'Full refund' }).expect(201))
        .body.data;
      await post(`/refunds/${refund.id}/approve`, accounts.token).expect(200);
      expect(await events('refund.paid')).toHaveLength(0);
      await post(`/refunds/${refund.id}/paid`, accounts.token, { reference: 'NEFT123' }).expect(200);
      expect(await events('refund.paid')).toEqual([
        expect.objectContaining({
          leadId,
          entityType: 'refund',
          entityId: refund.id,
          data: { bookingId: b.id, amountMinor: '1000000', currency: 'INR' },
        }),
      ]);

      // No workflow can start from them yet: the engine marks them dispatched and starts nothing.
      const r = await t.app.get(WorkflowEngine).tick(new Date());
      expect(r.started).toBe(0);
      const pending = await ownerTx(t, (tx) =>
        tx.domainEvent.count({
          where: { organizationId: org.org.id, type: { in: ['booking.confirmed', 'refund.paid'] }, dispatchedAt: null },
        }),
      );
      expect(pending).toBe(0);
    });
  });

  // ─── Authorization matrix ──────────────────────────────────────────────────

  describe('authorization matrix', () => {
    type Call = { name: string; perm: PermissionKey | null; run: (token: string) => Promise<number> };
    let leadId: string;
    beforeAll(async () => {
      leadId = (await post('/leads', org.token, { source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: phone() } }).expect(201))
        .body.data.id;
    });
    const calls: Call[] = [
      { name: 'GET /notifications', perm: null, run: async (tk) => (await get('/notifications', tk)).status },
      { name: 'GET /notifications/unread-count', perm: null, run: async (tk) => (await get('/notifications/unread-count', tk)).status },
      { name: 'POST /notifications/read-all', perm: null, run: async (tk) => (await post('/notifications/read-all', tk)).status },
      { name: 'GET /approval-rules', perm: 'approval_rule:manage', run: async (tk) => (await get('/approval-rules', tk)).status },
      {
        name: 'PUT /approval-rules/budget',
        perm: 'approval_rule:manage',
        run: async (tk) => (await put('/approval-rules/budget', tk, { limits: [] })).status,
      },
      { name: 'GET /leads/:id/touches', perm: 'lead:read', run: async (tk) => (await get(`/leads/${leadId}/touches`, tk)).status },
    ];
    const roleToken = (key: string) =>
      ({
        org_owner: org.token,
        org_admin: m.admin.token,
        sales_head: m.head.token,
        sales_manager: m.manager.token,
        sales_executive: m.exec1.token,
        marketing_manager: m.marketing.token,
        finance: m.finance.token,
      })[key];
    const cases = SYSTEM_ROLES.flatMap((role) =>
      calls.map((c) => [role.key, c.name, c.perm === null || role.permissions.includes(c.perm)] as const),
    );

    it.each(cases)('%s → %s allowed=%s', async (roleKey, callName, allowed) => {
      let token = roleToken(roleKey);
      if (!token) {
        await resetRateLimits();
        token = (await addMember(t, org.token, 'mkt', [roleKey], `${roleKey}-${++seq}@mkt.test`)).token;
      }
      const status = await calls.find((c) => c.name === callName)!.run(token);
      if (allowed) expect(status).not.toBe(403);
      else expect(status).toBe(403);
    });

    it('gives approval_rule:manage to the Owner and Org Admin only', () => {
      const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes('approval_rule:manage')).map((r) => r.key);
      expect(holders.sort()).toEqual(['org_admin', 'org_owner']);
    });
  });
});
