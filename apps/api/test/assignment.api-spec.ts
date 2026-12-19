import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `93${String(10_000_000 + ++seq * 7919).slice(-8)}`;
const ip = () => `203.0.113.${(++seq % 250) + 1}`;

async function project(t: TestApp, token: string, name: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(token, bearer)
    .send({ name: `${name} Co` })
    .expect(201);
  const p = await t.http().post(`${api}/projects`).auth(token, bearer).send({ companyId: co.body.data.id, name, city: 'Pune' }).expect(201);
  return p.body.data.id as string;
}

/** An organization with an owner, a sales head, three executives and a finance member. */
async function setup(t: TestApp, slug: string) {
  // Each setup signs in seven people; sign-in is limited to 10 a minute per address.
  await resetRateLimits();
  const o = await newOrg(t, slug);
  const tk: Record<string, string> = { owner: o.token };
  const mid: Record<string, string> = { owner: o.ownerMembershipId };
  for (const [name, role] of [
    ['head', 'sales_head'],
    ['manager', 'sales_manager'],
    ['exec1', 'sales_executive'],
    ['exec2', 'sales_executive'],
    ['exec3', 'sales_executive'],
    ['finance', 'finance'],
  ]) {
    const m = await addMember(t, o.token, slug, [role], `${name}@${slug}.test`);
    tk[name] = m.token;
    mid[name] = m.membershipId;
  }
  return { o, tk, mid };
}

describe('Lead assignment rules', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
  });
  afterAll(() => t.close());

  const rule = (token: string, body: Record<string, unknown>) => t.http().post(`${api}/assignment-rules`).auth(token, bearer).send(body);

  /** A lead source with no owner of its own, so the rules decide. */
  async function source(token: string, body: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post(`${api}/intake-sources`)
      .auth(token, bearer)
      .send({ name: `Form ${++seq}`, kind: 'API', channel: 'WEBSITE', ...body })
      .expect(201);
    return res.body.key as string;
  }

  async function capture(key: string) {
    const p = phone();
    await t
      .http()
      .post(`${api}/ingest/leads`)
      .set('X-Forwarded-For', ip())
      .set('X-Api-Key', key)
      .send({ name: `Buyer ${p}`, phone: p })
      .expect(202);
    return p;
  }

  async function leadFor(p: string) {
    return ownerTx(t, (tx) =>
      tx.lead.findFirstOrThrow({
        where: { contact: { phone: { endsWith: p } } },
        include: { activities: { orderBy: { createdAt: 'asc' } }, tasks: true },
      }),
    );
  }

  describe('managing rules', () => {
    let s: Awaited<ReturnType<typeof setup>>;
    let projectId: string;
    beforeAll(async () => {
      s = await setup(t, 'asg-crud');
      projectId = await project(t, s.o.token, 'Riverside Heights');
    });

    it('creates, lists and reads rules, with the pool in turn order', async () => {
      const res = await rule(s.tk.owner, {
        name: '  Portal leads  ',
        sources: ['PORTAL_99ACRES', 'PORTAL_MAGICBRICKS'],
        projectId,
        method: 'ROUND_ROBIN',
        memberIds: [s.mid.exec2, s.mid.exec1],
      }).expect(201);
      expect(res.body.data).toMatchObject({
        name: 'Portal leads',
        position: 0,
        active: true,
        sources: ['PORTAL_99ACRES', 'PORTAL_MAGICBRICKS'],
        project: { id: projectId, name: 'Riverside Heights' },
        method: 'ROUND_ROBIN',
        assignedCount: 0,
        version: 0,
      });
      expect(res.body.data.members.map((m: { id: string }) => m.id)).toEqual([s.mid.exec2, s.mid.exec1]);
      expect(res.body.data.members.every((m: { eligible: boolean }) => m.eligible)).toBe(true);

      const second = await rule(s.tk.owner, { name: 'Everything else', method: 'LEAST_LOADED', memberIds: [s.mid.exec3] }).expect(201);
      expect(second.body.data).toMatchObject({ position: 1, sources: [], project: null });

      const list = await t.http().get(`${api}/assignment-rules`).auth(s.tk.manager, bearer).expect(200);
      expect(list.body.data.map((r: { name: string }) => r.name)).toEqual(['Portal leads', 'Everything else']);
      await t.http().get(`${api}/assignment-rules/${second.body.data.id}`).auth(s.tk.manager, bearer).expect(200);
    });

    it('rejects bad input', async () => {
      await rule(s.tk.owner, { name: 'x', method: 'ROUND_ROBIN', memberIds: [] }).expect(400);
      await rule(s.tk.owner, { name: 'x', method: 'RANDOM', memberIds: [s.mid.exec1] }).expect(400);
      await rule(s.tk.owner, { name: 'x', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1, s.mid.exec1] }).expect(400);
      await rule(s.tk.owner, { name: 'x', method: 'ROUND_ROBIN', sources: ['FAX'], memberIds: [s.mid.exec1] }).expect(400);
      await rule(s.tk.owner, { name: '', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1] }).expect(400);
      await rule(s.tk.owner, { name: 'x', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1], extra: 1 }).expect(400);
      const unknown = await rule(s.tk.owner, {
        name: 'x',
        method: 'ROUND_ROBIN',
        projectId: '01a00000-0000-7000-8000-000000000000',
        memberIds: [s.mid.exec1],
      }).expect(422);
      expect(unknown.body.code).toBe('UNKNOWN_PROJECT');
      expect(
        (await rule(s.tk.owner, { name: 'Portal leads', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1] }).expect(409)).body.code,
      ).toBe('NAME_TAKEN');
    });

    it('lets a sales head pool only members within their own scope', async () => {
      // This sales head has no branch, so their scope is themselves (the safe default, see known issues).
      const res = await rule(s.tk.head, { name: 'Head pool', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1] }).expect(422);
      expect(res.body.code).toBe('INVALID_ASSIGNEE');
      await rule(s.tk.head, { name: 'Head pool', method: 'ROUND_ROBIN', memberIds: [s.mid.head] }).expect(201);
      const eligible = await t.http().get(`${api}/assignment-rules/eligible-members`).auth(s.tk.head, bearer).expect(200);
      expect(eligible.body.data.map((m: { id: string }) => m.id)).toEqual([s.mid.head]);
      const created = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data.find(
        (r: { name: string }) => r.name === 'Head pool',
      );
      await t.http().delete(`${api}/assignment-rules/${created.id}`).auth(s.tk.owner, bearer).expect(204);
    });

    it('only puts people who can work leads into a pool', async () => {
      const res = await rule(s.tk.owner, { name: 'Finance pool', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1, s.mid.finance] }).expect(
        422,
      );
      expect(res.body.code).toBe('INVALID_ASSIGNEE');
      const eligible = await t.http().get(`${api}/assignment-rules/eligible-members`).auth(s.tk.owner, bearer).expect(200);
      const ids = eligible.body.data.map((m: { id: string }) => m.id);
      expect(ids).toEqual(expect.arrayContaining([s.mid.exec1, s.mid.exec2, s.mid.exec3, s.mid.head, s.mid.manager]));
      expect(ids).not.toContain(s.mid.finance);
    });

    it('updates with optimistic locking and replaces the pool', async () => {
      const [first] = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data;
      const res = await t
        .http()
        .patch(`${api}/assignment-rules/${first.id}`)
        .auth(s.tk.owner, bearer)
        .set('If-Match', String(first.version))
        .send({ memberIds: [s.mid.exec3, s.mid.exec1], projectId: null, sources: [] })
        .expect(200);
      expect(res.body.data).toMatchObject({ version: first.version + 1, project: null, sources: [] });
      expect(res.body.data.members.map((m: { id: string }) => m.id)).toEqual([s.mid.exec3, s.mid.exec1]);
      const stale = await t
        .http()
        .patch(`${api}/assignment-rules/${first.id}`)
        .auth(s.tk.owner, bearer)
        .set('If-Match', String(first.version))
        .send({ active: false })
        .expect(412);
      expect(stale.body.code).toBe('STALE_VERSION');
      await t
        .http()
        .patch(`${api}/assignment-rules/${first.id}`)
        .auth(s.tk.owner, bearer)
        .send({ memberIds: [s.mid.finance] })
        .expect(422);
    });

    it('reorders only with the complete list', async () => {
      const ids = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data.map((r: { id: string }) => r.id);
      const res = await t
        .http()
        .put(`${api}/assignment-rules/order`)
        .auth(s.tk.owner, bearer)
        .send({ ids: [...ids].reverse() })
        .expect(200);
      expect(res.body.data.map((r: { id: string }) => r.id)).toEqual([...ids].reverse());
      expect(res.body.data.map((r: { position: number }) => r.position)).toEqual([0, 1]);
      const bad = await t
        .http()
        .put(`${api}/assignment-rules/order`)
        .auth(s.tk.owner, bearer)
        .send({ ids: [ids[0]] })
        .expect(422);
      expect(bad.body.code).toBe('ORDER_MISMATCH');
    });

    it('deletes a rule and records every change in the audit log', async () => {
      const r = await rule(s.tk.owner, { name: 'Temporary', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1] }).expect(201);
      await t.http().delete(`${api}/assignment-rules/${r.body.data.id}`).auth(s.tk.owner, bearer).set('If-Match', '0').expect(204);
      await t.http().get(`${api}/assignment-rules/${r.body.data.id}`).auth(s.tk.owner, bearer).expect(404);
      const actions = await ownerTx(t, async (tx) =>
        (await tx.auditLog.findMany({ where: { organizationId: s.o.org.id, action: { startsWith: 'assignment_rule.' } } })).map(
          (a) => a.action,
        ),
      );
      expect(actions).toEqual(
        expect.arrayContaining([
          'assignment_rule.created',
          'assignment_rule.updated',
          'assignment_rule.reordered',
          'assignment_rule.deleted',
        ]),
      );
    });
  });

  describe('sharing out leads', () => {
    let s: Awaited<ReturnType<typeof setup>>;
    let projectId: string;
    beforeAll(async () => {
      s = await setup(t, 'asg-run');
      projectId = await project(t, s.o.token, 'Green Valley');
    });

    it('leaves leads unassigned when no rule exists', async () => {
      const lead = await leadFor(await capture(await source(s.tk.owner)));
      expect(lead.ownerId).toBeNull();
      expect(lead.tasks).toHaveLength(0);
    });

    it('takes turns in pool order, gives the first-call task to the new owner and logs the rule', async () => {
      const r = await rule(s.tk.owner, {
        name: 'Website',
        sources: ['WEBSITE'],
        method: 'ROUND_ROBIN',
        memberIds: [s.mid.exec1, s.mid.exec2, s.mid.exec3],
      }).expect(201);
      const key = await source(s.tk.owner);
      const owners: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        const lead = await leadFor(await capture(key));
        owners.push(lead.ownerId);
        expect(lead.tasks).toHaveLength(1);
        expect(lead.tasks[0].assigneeId).toBe(lead.ownerId);
        const assigned = lead.activities.find((a) => a.type === 'ASSIGNED');
        expect(assigned).toMatchObject({ origin: 'SYSTEM', actorId: null, body: null });
        expect(assigned?.data).toMatchObject({ to: lead.ownerId, ruleId: r.body.data.id, ruleName: 'Website' });
      }
      expect(owners).toEqual([s.mid.exec1, s.mid.exec2, s.mid.exec3, s.mid.exec1]);
      const after = await t.http().get(`${api}/assignment-rules/${r.body.data.id}`).auth(s.tk.owner, bearer).expect(200);
      expect(after.body.data).toMatchObject({ assignedCount: 4, lastMemberId: s.mid.exec1, version: 0 });
    });

    it('keeps a source’s own owner and ignores rules for manual entry', async () => {
      const own = await leadFor(await capture(await source(s.tk.owner, { ownerId: s.mid.manager })));
      expect(own.ownerId).toBe(s.mid.manager);
      const p = phone();
      await t
        .http()
        .post(`${api}/leads`)
        .auth(s.tk.exec3, bearer)
        .send({ source: 'WEBSITE', contact: { fullName: 'Walk', phone: p } })
        .expect(201);
      expect((await leadFor(p)).ownerId).toBe(s.mid.exec3);
    });

    it('manual entry can ask the rules; a lead entered for someone else gets a deadline and a first-call task (F-06)', async () => {
      const enter = (token: string, body: Record<string, unknown>) =>
        t
          .http()
          .post(`${api}/leads`)
          .auth(token, bearer)
          .send({ source: 'WALK_IN', contact: { fullName: `Walk-in ${++seq}`, phone: phone() }, ...body });
      const tasks = (leadId: string) => ownerTx(t, (tx) => tx.task.findMany({ where: { leadId, status: 'OPEN' } }));
      await rule(s.tk.owner, { name: 'Walk-ins', sources: ['WALK_IN'], method: 'ROUND_ROBIN', memberIds: [s.mid.exec1] }).expect(201);
      const byRule = (await enter(s.tk.head, { assignment: 'RULES' }).expect(201)).body.data;
      expect(byRule.owner.id).toBe(s.mid.exec1);
      expect(byRule.responseSla?.dueAt).toBeTruthy();
      const t1 = await tasks(byRule.id);
      expect(t1).toHaveLength(1);
      expect(t1[0]).toMatchObject({ assigneeId: byRule.owner.id, type: 'FOLLOW_UP', origin: 'SYSTEM' });
      expect(t1[0].title).toMatch(/^Call Walk-in \d+ \(new Walk-in lead\)$/);
      // Named owner: the same.
      const named = (await enter(s.tk.owner, { ownerId: s.mid.exec2 }).expect(201)).body.data;
      expect(await tasks(named.id)).toHaveLength(1);
      // Entered for yourself: no deadline, no task (you are talking to the customer).
      const mine = (await enter(s.tk.exec3, {}).expect(201)).body.data;
      expect(mine.responseSla).toBeNull();
      expect(await tasks(mine.id)).toHaveLength(0);
      // Rules need lead:assign, and cannot be combined with an owner.
      await enter(s.tk.exec3, { assignment: 'RULES' }).expect(403);
      expect((await enter(s.tk.head, { assignment: 'RULES', ownerId: s.mid.exec1 }).expect(422)).body.code).toBe('OWNER_AND_RULES');
      await enter(s.tk.head, { assignment: 'ANYONE' }).expect(400);
    });

    it('tries rules in order: source and project filters first, then the catch-all', async () => {
      await rule(s.tk.owner, { name: 'Catch-all', method: 'ROUND_ROBIN', memberIds: [s.mid.head] }).expect(201);
      const green = await rule(s.tk.owner, { name: 'Green Valley', projectId, method: 'ROUND_ROBIN', memberIds: [s.mid.manager] }).expect(
        201,
      );
      const ids = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data.map(
        (r: { id: string; name: string }) => r.id,
      );
      // Most specific first: Green Valley, Website, Catch-all.
      await t
        .http()
        .put(`${api}/assignment-rules/order`)
        .auth(s.tk.owner, bearer)
        .send({ ids: [green.body.data.id, ...ids.filter((i: string) => i !== green.body.data.id)] })
        .expect(200);

      expect((await leadFor(await capture(await source(s.tk.owner, { projectId })))).ownerId).toBe(s.mid.manager);
      expect((await leadFor(await capture(await source(s.tk.owner, { channel: 'META_ADS' })))).ownerId).toBe(s.mid.head);
      expect([s.mid.exec1, s.mid.exec2, s.mid.exec3]).toContain((await leadFor(await capture(await source(s.tk.owner)))).ownerId);
    });

    it('skips members who were deactivated and rules that are off or have nobody left', async () => {
      const list = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data as {
        id: string;
        name: string;
        version: number;
      }[];
      const green = list.find((r) => r.name === 'Green Valley')!;
      await t.http().patch(`${api}/assignment-rules/${green.id}`).auth(s.tk.owner, bearer).send({ active: false }).expect(200);
      // With Green Valley off, a Green Valley website lead goes to the website pool.
      expect([s.mid.exec1, s.mid.exec2, s.mid.exec3]).toContain(
        (await leadFor(await capture(await source(s.tk.owner, { projectId })))).ownerId,
      );

      await t.http().post(`${api}/members/${s.mid.exec2}/deactivate`).auth(s.tk.owner, bearer).expect(200);
      const key = await source(s.tk.owner);
      const owners = [];
      for (let i = 0; i < 4; i++) owners.push((await leadFor(await capture(key))).ownerId);
      expect(owners).not.toContain(s.mid.exec2);
      expect(new Set(owners)).toEqual(new Set([s.mid.exec1, s.mid.exec3]));
      const view = (await t.http().get(`${api}/assignment-rules`).auth(s.tk.owner, bearer)).body.data.find(
        (r: { name: string }) => r.name === 'Website',
      );
      expect(view.members.find((m: { id: string }) => m.id === s.mid.exec2).eligible).toBe(false);

      // A pool of only deactivated people falls through to the next rule.
      await t.http().post(`${api}/members/${s.mid.exec1}/deactivate`).auth(s.tk.owner, bearer).expect(200);
      await t.http().post(`${api}/members/${s.mid.exec3}/deactivate`).auth(s.tk.owner, bearer).expect(200);
      expect((await leadFor(await capture(key))).ownerId).toBe(s.mid.head);
    });
  });

  describe('least loaded', () => {
    it('gives the lead to whoever has the fewest open leads, taking turns on ties', async () => {
      const s = await setup(t, 'asg-load');
      // exec1 already has two open leads of their own.
      for (let i = 0; i < 2; i++) {
        await t
          .http()
          .post(`${api}/leads`)
          .auth(s.tk.exec1, bearer)
          .send({ source: 'WALK_IN', contact: { fullName: 'Own', phone: phone() } })
          .expect(201);
      }
      await rule(s.tk.owner, { name: 'Balanced', method: 'LEAST_LOADED', memberIds: [s.mid.exec1, s.mid.exec2, s.mid.exec3] }).expect(201);
      const key = await source(s.tk.owner);
      const owners = [];
      for (let i = 0; i < 5; i++) owners.push((await leadFor(await capture(key))).ownerId);
      // exec2 and exec3 catch up first; then all three are level and take turns.
      expect(owners.slice(0, 4).sort()).toEqual([s.mid.exec2, s.mid.exec2, s.mid.exec3, s.mid.exec3].sort());
      expect(owners[4]).toBe(s.mid.exec1);
    });
  });

  describe('under load', () => {
    it('shares 12 simultaneous leads exactly 4 each', async () => {
      const s = await setup(t, 'asg-race');
      await rule(s.tk.owner, { name: 'Race', method: 'ROUND_ROBIN', memberIds: [s.mid.exec1, s.mid.exec2, s.mid.exec3] }).expect(201);
      const key = await source(s.tk.owner);
      const phones = await Promise.all(Array.from({ length: 12 }, () => capture(key)));
      const owners = await Promise.all(phones.map(async (p) => (await leadFor(p)).ownerId));
      const counts = new Map<string | null, number>();
      for (const o of owners) counts.set(o, (counts.get(o) ?? 0) + 1);
      expect([...counts.entries()].sort()).toEqual(
        [
          [s.mid.exec1, 4],
          [s.mid.exec2, 4],
          [s.mid.exec3, 4],
        ].sort(),
      );
    });
  });

  describe('CSV import', () => {
    it('uses the rules for rows without an owner, and the named owner otherwise', async () => {
      const s = await setup(t, 'asg-imp');
      await rule(s.tk.owner, { name: 'Imports', method: 'ROUND_ROBIN', memberIds: [s.mid.exec2] }).expect(201);
      const [a, b] = [phone(), phone()];
      await t
        .http()
        .post(`${api}/leads/import`)
        .auth(s.tk.owner, bearer)
        .set('X-Forwarded-For', ip())
        .send({
          fileName: 'x.csv',
          defaults: { source: 'PORTAL_99ACRES' },
          rows: [
            { name: 'A', phone: a },
            { name: 'B', phone: b, ownerEmail: `exec3@asg-imp.test` },
          ],
        })
        .expect(200);
      expect((await leadFor(a)).ownerId).toBe(s.mid.exec2);
      expect((await leadFor(b)).ownerId).toBe(s.mid.exec3);
      // Imports create no first-call tasks, whoever the owner is.
      expect((await leadFor(a)).tasks).toHaveLength(0);
    });
  });

  describe('tenant isolation', () => {
    it('never shows, changes or uses another organization’s rules or members', async () => {
      const a = await setup(t, 'asg-a');
      const b = await setup(t, 'asg-b');
      const theirs = await rule(b.tk.owner, { name: 'Theirs', method: 'ROUND_ROBIN', memberIds: [b.mid.exec1] }).expect(201);
      const id = theirs.body.data.id;
      await t.http().get(`${api}/assignment-rules/${id}`).auth(a.tk.owner, bearer).expect(404);
      await t.http().patch(`${api}/assignment-rules/${id}`).auth(a.tk.owner, bearer).send({ active: false }).expect(404);
      await t.http().delete(`${api}/assignment-rules/${id}`).auth(a.tk.owner, bearer).expect(404);
      expect((await t.http().get(`${api}/assignment-rules`).auth(a.tk.owner, bearer)).body.data).toEqual([]);
      const order = await t
        .http()
        .put(`${api}/assignment-rules/order`)
        .auth(a.tk.owner, bearer)
        .send({ ids: [id] })
        .expect(422);
      expect(order.body.code).toBe('ORDER_MISMATCH');
      expect((await rule(a.tk.owner, { name: 'Steal', method: 'ROUND_ROBIN', memberIds: [b.mid.exec1] }).expect(422)).body.code).toBe(
        'INVALID_ASSIGNEE',
      );
      const eligible = await t.http().get(`${api}/assignment-rules/eligible-members`).auth(a.tk.owner, bearer).expect(200);
      expect(eligible.body.data.map((m: { id: string }) => m.id)).not.toContain(b.mid.exec1);
      // A's leads are never assigned by B's rule.
      expect((await leadFor(await capture(await source(a.tk.owner)))).ownerId).toBeNull();
      const still = await ownerTx(t, (tx) => tx.assignmentRule.findUniqueOrThrow({ where: { id } }));
      expect(still).toMatchObject({ active: true, assignedCount: 0 });
    });
  });
});

describe('Assignment rules authorization matrix', () => {
  let t: TestApp;
  let ruleId: string;
  let execId: string;
  const tokens = new Map<string, string>();
  const calls: { name: string; perm: PermissionKey; ok: number; run: (tk: string) => Promise<number> }[] = [
    {
      name: 'GET /assignment-rules',
      perm: 'assignment:read',
      ok: 200,
      run: async (tk) => (await t.http().get(`${api}/assignment-rules`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /assignment-rules/:id',
      perm: 'assignment:read',
      ok: 200,
      run: async (tk) => (await t.http().get(`${api}/assignment-rules/${ruleId}`).auth(tk, bearer)).status,
    },
    {
      name: 'GET /assignment-rules/eligible-members',
      perm: 'assignment:manage',
      ok: 200,
      run: async (tk) => (await t.http().get(`${api}/assignment-rules/eligible-members`).auth(tk, bearer)).status,
    },
    {
      name: 'POST /assignment-rules',
      perm: 'assignment:manage',
      ok: 201,
      run: async (tk) =>
        (
          await t
            .http()
            .post(`${api}/assignment-rules`)
            .auth(tk, bearer)
            .send({ name: `M ${++seq}`, method: 'ROUND_ROBIN', memberIds: [execId] })
        ).status,
    },
    {
      name: 'PATCH /assignment-rules/:id',
      perm: 'assignment:manage',
      ok: 200,
      run: async (tk) => (await t.http().patch(`${api}/assignment-rules/${ruleId}`).auth(tk, bearer).send({ active: true })).status,
    },
    {
      name: 'PUT /assignment-rules/order',
      perm: 'assignment:manage',
      // A partial list is refused after the permission check, which is all this row needs to show.
      ok: 422,
      run: async (tk) =>
        (
          await t
            .http()
            .put(`${api}/assignment-rules/order`)
            .auth(tk, bearer)
            .send({ ids: [ruleId] })
        ).status,
    },
    {
      name: 'DELETE /assignment-rules/:id',
      perm: 'assignment:manage',
      ok: 404,
      run: async (tk) => (await t.http().delete(`${api}/assignment-rules/01a00000-0000-7000-8000-000000000000`).auth(tk, bearer)).status,
    },
  ];

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'asg-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      const m = await addMember(t, owner.token, 'asg-matrix', [role.key], `${role.key}@asg-matrix.test`);
      tokens.set(role.key, m.token);
      if (role.key === 'sales_executive') execId = m.membershipId;
    }
    ruleId = (
      await t
        .http()
        .post(`${api}/assignment-rules`)
        .auth(owner.token, bearer)
        .send({ name: 'Matrix', method: 'ROUND_ROBIN', memberIds: [execId] })
        .expect(201)
    ).body.data.id;
    await t
      .http()
      .post(`${api}/assignment-rules`)
      .auth(owner.token, bearer)
      .send({ name: 'Matrix 2', method: 'ROUND_ROBIN', memberIds: [execId] })
      .expect(201);
  });
  afterAll(() => t.close());

  for (const role of SYSTEM_ROLES) {
    for (const call of calls) {
      const allowed = role.permissions.includes(call.perm);
      it(`${role.key} ${allowed ? 'may' : 'may not'} ${call.name}`, async () => {
        const status = await call.run(tokens.get(role.key)!);
        if (allowed) expect([call.ok, ...(call.name.startsWith('POST') ? [422] : [])]).toContain(status);
        else expect(status).toBe(403);
      });
    }
  }
});
