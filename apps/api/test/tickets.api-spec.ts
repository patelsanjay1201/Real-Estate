import { PrismaClient, SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { TicketJobsService } from '../src/modules/tickets/ticket-jobs.service';
import { addMember, createTestApp, login, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE, uniq } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9195${String(30_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;
const uuid = '00000000-0000-7000-8000-000000000000';
const DAY = 86_400_000;
const PDF = Buffer.from('%PDF-1.4\nticket test file\n%%EOF');

type Member = { membershipId: string; token: string };
type Customer = { leadId: string; bookingId: string; email: string; token: string; name: string };

describe('Support tickets', () => {
  let t: TestApp;
  let jobs: TicketJobsService;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let boss: Member;
  let crm: Member;
  let crm2: Member;
  let exec: Member;
  let exec2: Member;
  let inv: Awaited<ReturnType<typeof inventory>>;

  const get = (path: string, token = org.token) => t.http().get(`${api}${path}`).auth(token, bearer);
  const post = (path: string, body: object = {}, token = org.token) => t.http().post(`${api}${path}`).auth(token, bearer).send(body);
  const patch = (path: string, body: object, token = org.token) => t.http().patch(`${api}${path}`).auth(token, bearer).send(body);
  const put = (path: string, body: object, token = org.token) => t.http().put(`${api}${path}`).auth(token, bearer).send(body);

  const lead = async (token = exec.token, contact: object = {}) =>
    (await post('/leads', { source: 'WALK_IN', contact: { fullName: `Buyer ${++seq}`, phone: phone(), ...contact } }, token).expect(201))
      .body.data.id as string;
  async function book(leadId: string) {
    const [unitId] = await inv.units(1);
    const b = (await post(`/leads/${leadId}/bookings`, { unitId, agreedPriceMinor: PRICE }).expect(201)).body.data;
    await post(`/bookings/${b.id}/approve`, {}, boss.token).expect(200);
    return b.id as string;
  }
  async function signIn(email: string) {
    await t.http().post(`${api}/portal/auth/request-code`).send({ organization: 'support', email }).expect(202);
    const mail = t.mail.sent.filter((m) => m.to === email && /sign-in code/.test(m.subject)).at(-1)!;
    const code = /code is (\d{6})/.exec(mail.text)![1];
    const r = await t.http().post(`${api}/portal/auth/verify`).send({ organization: 'support', email, code }).expect(200);
    return r.body.data.accessToken as string;
  }
  /** A customer of the first sales executive with a confirmed booking, signed in to the portal. */
  async function customer(): Promise<Customer> {
    const email = `${uniq('buyer')}@example.com`;
    const name = `Portal Buyer ${++seq}`;
    const leadId = await lead(exec.token, { email, fullName: name });
    const bookingId = await book(leadId);
    await post(`/leads/${leadId}/portal-access`).expect(201);
    return { leadId, bookingId, email, name, token: await signIn(email) };
  }
  const request = (extra: object = {}) => ({
    subject: 'Water leaking in the bathroom',
    message: 'There is a leak under the basin.',
    category: 'MAINTENANCE',
    ...extra,
  });
  const ask = async (c: Customer, extra: object = {}) =>
    (await post('/portal/tickets', request(extra), c.token).expect(201)).body.data as { id: string; number: string };
  const raise = async (leadId: string, extra: object = {}, token = crm.token) =>
    (await post(`/leads/${leadId}/tickets`, request(extra), token).expect(201)).body.data;
  const reply = (id: string, body: object = {}, token = crm.token) =>
    post(`/tickets/${id}/messages`, { message: 'We are on it.', ...body }, token);
  const resolve = (id: string, token = crm.token) => post(`/tickets/${id}/resolve`, { message: 'The pipe was replaced.' }, token);
  const row = (id: string) => ownerTx(t, (tx) => tx.ticket.findUniqueOrThrow({ where: { id } }));
  const set = (id: string, data: object) => ownerTx(t, (tx) => tx.ticket.update({ where: { id }, data }));
  const notices = (id: string, kind: string) =>
    ownerTx(t, async (tx) =>
      (await tx.notification.findMany({ where: { entityId: id, kind }, orderBy: { id: 'asc' } })).map((n) => n.memberId).sort(),
    );
  const audits = (id: string) =>
    ownerTx(t, async (tx) => (await tx.auditLog.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } })).map((a) => a.action));
  const mails = (email: string, number: string) => t.mail.sent.filter((m) => m.to === email && m.subject.includes(`${number} `));

  beforeAll(async () => {
    t = await createTestApp();
    jobs = t.app.get(TicketJobsService);
    await resetDatabase(t);
    org = await newOrg(t, 'support');
    other = await newOrg(t, 'support-x');
    boss = await addMember(t, org.token, 'support', ['org_owner'], 'boss@support.test');
    crm = await addMember(t, org.token, 'support', ['crm_executive'], 'crm@support.test');
    crm2 = await addMember(t, org.token, 'support', ['crm_executive'], 'crm2@support.test');
    exec = await addMember(t, org.token, 'support', ['sales_executive'], 'exec@support.test');
    exec2 = await addMember(t, org.token, 'support', ['sales_executive'], 'exec2@support.test');
    inv = await inventory(t, org.token, boss.token);
    // The CRM executive works in the sales executive's branch; the second one in another branch.
    const companyId = (await get('/companies').expect(200)).body.data[0].id;
    const [pune, nashik] = await Promise.all(
      ['Pune', 'Nashik'].map(async (name) => (await post('/branches', { companyId, name }).expect(201)).body.data.id as string),
    );
    for (const m of [crm, exec]) await patch(`/members/${m.membershipId}`, { branchId: pune }).expect(200);
    for (const m of [crm2, exec2]) await patch(`/members/${m.membershipId}`, { branchId: nashik }).expect(200);
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('a customer in the portal', () => {
    it('raises a request that waits for the people who can take it, with both deadlines', async () => {
      const c = await customer();
      const mine = await ask(c, { bookingId: c.bookingId });
      expect(mine).toMatchObject({ status: 'OPEN', category: 'MAINTENANCE', booking: { id: c.bookingId }, rating: null });
      const { body } = await get(`/tickets/${mine.id}`, crm.token).expect(200);
      expect(body.data).toMatchObject({
        number: mine.number,
        priority: 'NORMAL',
        needsReply: true,
        assignee: null,
        raisedBy: { kind: 'CUSTOMER', fullName: c.name },
        customerInPortal: true,
        firstRespondedAt: null,
        responseOverdue: false,
        messages: [expect.objectContaining({ author: 'CUSTOMER', body: 'There is a leak under the basin.', by: null })],
      });
      expect(new Date(body.data.firstResponseDueAt).getTime()).toBeLessThan(new Date(body.data.resolveDueAt).getTime());
      // Everyone who can take it and may see it: both owners and the CRM executive of that branch, nobody else.
      expect(await notices(mine.id, 'ticket.created')).toEqual([org.ownerMembershipId, boss.membershipId, crm.membershipId].sort());
      const [event, activity, audit] = await ownerTx(t, async (tx) => [
        await tx.domainEvent.findFirst({ where: { type: 'ticket.created', entityId: mine.id } }),
        await tx.leadActivity.findFirst({ where: { leadId: c.leadId, type: 'TICKET_RAISED' } }),
        await tx.auditLog.findFirst({ where: { action: 'ticket.created', entityId: mine.id } }),
      ]);
      expect(event).toMatchObject({ leadId: c.leadId, data: { category: 'MAINTENANCE', byCustomer: true } });
      expect(activity).toMatchObject({ actorId: null, data: { number: mine.number } });
      expect(audit).toMatchObject({ actorType: 'CUSTOMER' });
      // What the customer wrote is not copied into the audit log or the event.
      expect(JSON.stringify([event, audit])).not.toContain('basin');
    });

    it('sees the answer but never the note, the staff name, the assignee or the priority', async () => {
      const c = await customer();
      const { id, number } = await ask(c);
      await reply(id, { message: 'SECRET internal remark', internal: true }).expect(201);
      expect((await row(id)).firstRespondedAt).toBeNull();
      expect(mails(c.email, number)).toHaveLength(0);
      const after = (await reply(id, { message: 'A plumber comes tomorrow.' }).expect(201)).body.data;
      expect(after).toMatchObject({ status: 'IN_PROGRESS', needsReply: false });
      expect(after.firstRespondedAt).not.toBeNull();
      const seen = (await get(`/portal/tickets/${id}`, c.token).expect(200)).body.data;
      expect(seen.messages.map((m: { body: string; mine: boolean }) => [m.body, m.mine])).toEqual([
        ['There is a leak under the basin.', true],
        ['A plumber comes tomorrow.', false],
      ]);
      const text = JSON.stringify([seen, (await get('/portal/tickets', c.token).expect(200)).body]);
      for (const secret of ['SECRET', 'crm', 'priority', 'assignee', 'DueAt', crm.membershipId]) expect(text).not.toContain(secret);
      // The email says there is news, not what it is; staff see that it went out.
      expect(mails(c.email, number)).toHaveLength(1);
      expect(mails(c.email, number)[0].text).not.toContain('plumber');
      const messages = (await get(`/tickets/${id}`, crm.token).expect(200)).body.data.messages;
      expect(messages.map((m: { kind: string; customerNotifiedAt: string | null }) => [m.kind, !!m.customerNotifiedAt])).toEqual([
        ['REPLY', false],
        ['NOTE', false],
        ['REPLY', true],
      ]);
    });

    it('sees only their own requests, and can only name their own booking', async () => {
      const [a, b] = [await customer(), await customer()];
      const { id } = await ask(a);
      await get(`/portal/tickets/${id}`, b.token).expect(404);
      await post(`/portal/tickets/${id}/messages`, { message: 'Hello' }, b.token).expect(404);
      await post(`/portal/tickets/${id}/rating`, { rating: 1 }, b.token).expect(404);
      expect((await get('/portal/tickets', b.token).expect(200)).body.data).toEqual([]);
      expect((await post('/portal/tickets', request({ bookingId: a.bookingId }), b.token).expect(422)).body.code).toBe('UNKNOWN_BOOKING');
      await post('/portal/tickets', request({ priority: 'URGENT' }), b.token).expect(400);
      await post('/portal/tickets', request({ message: '  ' }), b.token).expect(400);
    });

    it('is told to wait when too many requests are open', async () => {
      const c = await customer();
      const { id } = await ask(c);
      const copy: Partial<Awaited<ReturnType<typeof row>>> = await row(id);
      delete copy.id;
      await ownerTx(t, (tx) =>
        tx.ticket.createMany({ data: Array.from({ length: 19 }, (_, n) => ({ ...copy, number: 1000 + n })) as never }),
      );
      expect((await post('/portal/tickets', request(), c.token).expect(422)).body.code).toBe('TOO_MANY_OPEN');
      await ownerTx(t, (tx) => tx.ticket.deleteMany({ where: { number: { gte: 1000 } } }));
    });

    it('rates a resolved request once, and reopens it by replying within a week', async () => {
      const c = await customer();
      const { id, number } = await ask(c);
      const rate = (rating: number) => post(`/portal/tickets/${id}/rating`, { rating, comment: 'Quick' }, c.token);
      expect((await rate(5).expect(422)).body.code).toBe('NOT_RESOLVED');
      const done = (await resolve(id).expect(200)).body.data;
      expect(done).toMatchObject({ status: 'RESOLVED', resolvedBy: { id: crm.membershipId }, needsReply: false });
      expect(mails(c.email, number).at(-1)!.text).toMatch(/resolved/);
      await rate(6).expect(400);
      expect((await rate(4).expect(201)).body.data).toMatchObject({ rating: { stars: 4, comment: 'Quick' }, allowed: { rate: false } });
      expect((await rate(1).expect(409)).body.code).toBe('ALREADY_RATED');
      const again = (await post(`/portal/tickets/${id}/messages`, { message: 'It leaks again' }, c.token).expect(201)).body.data;
      expect(again).toMatchObject({ status: 'IN_PROGRESS', rating: null, resolvedAt: null });
      expect(await row(id)).toMatchObject({ reopenCount: 1, needsReply: true, resolvedById: null });
      expect(await notices(id, 'ticket.reopened')).toContain(crm.membershipId);
      expect(await audits(id)).toEqual(['ticket.created', 'ticket.resolved', 'ticket.rated', 'ticket.reopened']);
      // Resolved again, but more than a week ago.
      await resolve(id).expect(200);
      await set(id, { resolvedAt: new Date(Date.now() - 8 * DAY) });
      expect((await post(`/portal/tickets/${id}/messages`, { message: 'Late' }, c.token).expect(422)).body.code).toBe('TICKET_CLOSED');
      expect((await post(`/tickets/${id}/reopen`, { message: 'Late too' }, crm.token).expect(422)).body.code).toBe('TICKET_CLOSED');
    });

    it('loses the requests with the portal access, and staff see that nobody was emailed', async () => {
      const c = await customer();
      const { id, number } = await ask(c);
      await post(`/leads/${c.leadId}/portal-access/revoke`).expect(200);
      await get('/portal/tickets', c.token).expect(401);
      expect((await reply(id).expect(201)).body.data.customerInPortal).toBe(false);
      expect(mails(c.email, number)).toHaveLength(0);
      expect((await get(`/tickets/${id}`, crm.token).expect(200)).body.data.messages.at(-1).customerNotifiedAt).toBeNull();
    });
  });

  describe('staff', () => {
    it('raise a ticket for a customer without the portal: no first-answer deadline', async () => {
      const leadId = await lead();
      const k = await raise(leadId, { priority: 'URGENT' });
      expect(k).toMatchObject({
        priority: 'URGENT',
        customerInPortal: false,
        firstResponseDueAt: null,
        needsReply: false,
        raisedBy: { kind: 'MEMBER' },
      });
      expect(k.resolveDueAt).not.toBeNull();
      // Whoever raised it is not told about it.
      expect(await notices(k.id, 'ticket.created')).toEqual([org.ownerMembershipId, boss.membershipId].sort());
      const elsewhere = await customer();
      await post(`/leads/${leadId}/tickets`, request({ bookingId: elsewhere.bookingId }), crm.token).expect(422);
      await post(`/leads/${uuid}/tickets`, request(), crm.token).expect(404);
    });

    it('see tickets of leads in their scope and tickets given to them', async () => {
      const k = await raise(await lead());
      await get(`/tickets/${k.id}`, exec.token).expect(200); // the lead's owner, read only
      await reply(k.id, {}, exec.token).expect(403);
      for (const m of [exec2, crm2]) await get(`/tickets/${k.id}`, m.token).expect(404);
      await reply(k.id, {}, crm2.token).expect(404);
      await patch(`/tickets/${k.id}`, { assigneeId: crm2.membershipId }, crm.token).expect(200);
      expect(await notices(k.id, 'ticket.assigned')).toEqual([crm2.membershipId]);
      await reply(k.id, {}, crm2.token).expect(201);
      const mine = (await get('/tickets?view=mine', crm2.token).expect(200)).body.data;
      expect(mine.map((x: { id: string }) => x.id)).toEqual([k.id]);
      // Giving it away again takes the view with it; the answer to that change still comes back.
      await patch(`/tickets/${k.id}`, { assigneeId: null }, crm2.token).expect(200);
      await get(`/tickets/${k.id}`, crm2.token).expect(404);
    });

    it('give tickets only to active members who can handle them', async () => {
      const k = await raise(await lead());
      for (const assigneeId of [exec.membershipId, other.ownerMembershipId, uuid])
        expect((await patch(`/tickets/${k.id}`, { assigneeId }, crm.token).expect(422)).body.code).toBe('CANNOT_HANDLE_TICKETS');
      const ids = (await get('/tickets/options', crm.token).expect(200)).body.data.assignees.map((a: { id: string }) => a.id);
      expect(ids.sort()).toEqual([org.ownerMembershipId, boss.membershipId, crm.membershipId, crm2.membershipId].sort());
    });

    it('refuse a change made on an old version', async () => {
      const k = await raise(await lead());
      await patch(`/tickets/${k.id}`, { subject: 'New subject' }, crm.token).set('If-Match', `"${k.version}"`).expect(200);
      const stale = await patch(`/tickets/${k.id}`, { subject: 'Other' }, crm.token).set('If-Match', `"${k.version}"`).expect(412);
      expect(stale.body.code).toBe('STALE_VERSION');
    });

    it('pause the deadline while waiting for the customer, whose reply starts it again', async () => {
      const c = await customer();
      const { id } = await ask(c);
      expect((await post(`/tickets/${id}/status`, { status: 'WAITING_ON_CUSTOMER' }, crm.token).expect(422)).body.code).toBe('REPLY_FIRST');
      const due = (await row(id)).resolveDueAt!;
      const w = (await reply(id, { waitForCustomer: true }).expect(201)).body.data;
      expect(w).toMatchObject({ status: 'WAITING_ON_CUSTOMER', resolveDueAt: null });
      await set(id, { waitingSince: new Date(Date.now() - 3 * DAY) });
      await post(`/portal/tickets/${id}/messages`, { message: 'Here you go' }, c.token).expect(201);
      const after = await row(id);
      expect(after).toMatchObject({ status: 'IN_PROGRESS', waitingSince: null, needsReply: true });
      // Three calendar days are three working days of 11 hours.
      expect(after.pausedMinutes).toBeGreaterThanOrEqual(3 * 660 - 1);
      expect(after.pausedMinutes).toBeLessThanOrEqual(3 * 660);
      expect(after.resolveDueAt!.getTime()).toBeGreaterThan(due.getTime());
      expect(await notices(id, 'ticket.customer_replied')).toContain(crm.membershipId);
      await reply(id, { internal: true, waitForCustomer: true }).expect(422);
    });

    it('change the priority and get its deadlines, counted from when the ticket came in', async () => {
      const c = await customer();
      const { id } = await ask(c);
      const before = await row(id);
      const p = (await patch(`/tickets/${id}`, { priority: 'URGENT' }, crm.token).expect(200)).body.data;
      expect(new Date(p.firstResponseDueAt).getTime()).toBeLessThan(before.firstResponseDueAt!.getTime());
      expect(new Date(p.resolveDueAt).getTime()).toBeLessThan(before.resolveDueAt!.getTime());
      expect(await row(id)).toMatchObject({ firstResponseMinutes: 60, resolveMinutes: 660 });
      expect(await audits(id)).toEqual(['ticket.created', 'ticket.updated']);
    });

    it('close a duplicate with a reason, for good', async () => {
      const c = await customer();
      const { id } = await ask(c);
      await post(`/tickets/${id}/close`, {}, crm.token).expect(400);
      await post(`/tickets/${id}/close`, { message: 'Same as your other request' }, crm.token).expect(200);
      for (const call of [reply(id), resolve(id), patch(`/tickets/${id}`, { priority: 'LOW' }, crm.token)])
        expect((await call.expect(422)).body.code).toMatch(/TICKET_(CLOSED|STATUS)/);
      expect((await post(`/tickets/${id}/reopen`, { message: 'Open it' }, crm.token).expect(422)).body.code).toBe('TICKET_CLOSED');
      const seen = (await get(`/portal/tickets/${id}`, c.token).expect(200)).body.data;
      expect(seen).toMatchObject({ status: 'CLOSED', allowed: { reply: false, rate: false } });
      expect(seen.messages.at(-1)).toMatchObject({ kind: 'CLOSURE', body: 'Same as your other request' });
      expect((await post(`/portal/tickets/${id}/rating`, { rating: 1 }, c.token).expect(422)).body.code).toBe('NOT_RESOLVED');
    });

    it('find tickets by number, words, customer, status and what needs doing', async () => {
      const c = await customer();
      const { id, number } = await ask(c, { subject: 'Parking slot markings' });
      const ids = async (q: string) =>
        (await get(`/tickets?limit=200&${q}`).expect(200)).body.data.map((x: { id: string }) => x.id) as string[];
      expect(await ids(`q=${number.toLowerCase()}`)).toEqual([id]);
      expect(await ids('q=parking%20slot')).toEqual([id]);
      expect(await ids(`q=${encodeURIComponent(c.name)}`)).toEqual([id]);
      expect(await ids(`leadId=${c.leadId}`)).toEqual([id]);
      expect(await ids('view=unassigned')).toContain(id);
      expect(await ids('view=overdue')).not.toContain(id);
      const { overdue } = (await get('/tickets/summary').expect(200)).body.data;
      await set(id, { firstResponseDueAt: new Date(Date.now() - 1000) });
      expect(await ids('view=overdue')).toContain(id);
      expect((await get('/tickets/summary').expect(200)).body.data.overdue).toBe(overdue + 1);
      await resolve(id).expect(200);
      expect(await ids('view=open')).not.toContain(id);
      expect(await ids('status=RESOLVED&category=MAINTENANCE&priority=NORMAL')).toContain(id);
      const first = (await get('/tickets?limit=1').expect(200)).body;
      const second = (await get(`/tickets?limit=1&cursor=${first.page.nextCursor}`).expect(200)).body;
      expect(second.data[0].id).not.toBe(first.data[0].id);
    });

    it('number tickets without gaps or repeats when many arrive at once', async () => {
      const leadId = await lead();
      const rows = await Promise.all(Array.from({ length: 8 }, () => raise(leadId)));
      const n = rows.map((r) => Number(r.number.slice(3))).sort((a, b) => a - b);
      expect(n).toEqual(Array.from({ length: 8 }, (_, i) => n[0] + i));
    });
  });

  it('hides phone and email from a role that may not see them', async () => {
    const role = { key: 'desk_viewer', name: 'Desk viewer', scope: 'ORGANIZATION', permissions: ['ticket:read'] };
    await post('/roles', role).expect(201);
    const viewer = await addMember(t, org.token, 'support', ['desk_viewer'], 'viewer@support.test');
    const c = await customer();
    const { id } = await ask(c);
    const seen = (await get(`/tickets/${id}`, viewer.token).expect(200)).body.data;
    expect(seen.customer.phone).toContain('***');
    expect(seen.customer.email).toMatch(/^b\*\*\*@/);
  });

  describe('files', () => {
    const send = (path: string, token: string, fields: Record<string, string>, files: [Buffer, string][]) => {
      let r = t.http().post(`${api}${path}`).auth(token, bearer);
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      for (const [b, name] of files) r = r.attach('files', b, name);
      return r;
    };
    const fields = { subject: 'Damp wall', message: 'Photo attached', category: 'MAINTENANCE' };

    it('go with a message, and reach only those who may read it', async () => {
      const [c, stranger] = [await customer(), await customer()];
      const made = (await send('/portal/tickets', c.token, fields, [[PDF, 'wall.pdf']]).expect(201)).body.data;
      const fromCustomer = made.messages[0].files[0];
      expect(fromCustomer).toMatchObject({ fileName: 'wall.pdf', sizeBytes: PDF.length });
      const noted = await send(`/tickets/${made.id}/messages`, crm.token, { message: 'Quote', internal: 'true' }, [[PDF, 'quote.pdf']]);
      expect(noted.status).toBe(201);
      const messages = (await get(`/tickets/${made.id}`, crm.token).expect(200)).body.data.messages;
      const secret = messages[1].files[0];
      expect(messages[1].kind).toBe('NOTE');
      const bytes = await get(`/tickets/files/${fromCustomer.id}/content`, crm.token).expect(200);
      expect(bytes.headers['content-disposition']).toContain('attachment');
      expect(Buffer.from(bytes.body as Buffer).equals(PDF)).toBe(true);
      await get(`/tickets/files/${secret.id}/content`, crm.token).expect(200);
      await get(`/portal/tickets/files/${fromCustomer.id}/content`, c.token).expect(200);
      await get(`/portal/tickets/files/${secret.id}/content`, c.token).expect(404); // an internal note's file
      await get(`/portal/tickets/files/${fromCustomer.id}/content`, stranger.token).expect(404);
      await get(`/tickets/files/${fromCustomer.id}/content`, crm2.token).expect(404);
      await get(`/tickets/files/${fromCustomer.id}/content`, other.token).expect(404);
      expect((await audits(made.id)).filter((a) => a === 'ticket.file_downloaded')).toHaveLength(3);
    });

    it('are refused when too many, too large or not a document or picture, and nothing is saved', async () => {
      const c = await customer();
      const bad: [[Buffer, string][], string][] = [
        [[[Buffer.from('<script>'), 'x.pdf']], 'FILE_TYPE_NOT_ALLOWED'],
        [[[Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024)]), 'big.pdf']], 'FILE_TOO_LARGE'],
        [Array.from({ length: 4 }, () => [PDF, 'a.pdf'] as [Buffer, string]), 'TOO_MANY_FILES'],
      ];
      for (const [files, code] of bad) expect((await send('/portal/tickets', c.token, fields, files).expect(422)).body.code).toBe(code);
      expect((await get('/portal/tickets', c.token).expect(200)).body.data).toEqual([]);
    });
  });

  describe('settings', () => {
    it('send a category to its person, and to nobody once that person cannot take it', async () => {
      const temp = await addMember(t, org.token, 'support', ['crm_executive'], 'temp@support.test');
      const routes = [{ category: 'PAYMENT', assigneeId: temp.membershipId }];
      const saved = (await put('/tickets/settings', { routes, targets: [] }).expect(200)).body.data;
      expect(saved.routes.find((r: { category: string }) => r.category === 'PAYMENT').assignee).toMatchObject({ id: temp.membershipId });
      expect(saved.targets).toHaveLength(4);
      const c = await customer();
      const { id } = await ask(c, { category: 'PAYMENT' });
      expect((await row(id)).assigneeId).toBe(temp.membershipId);
      expect(await notices(id, 'ticket.created')).toEqual([temp.membershipId]);
      // Not in the branch of the lead, but given the ticket: they can open it.
      await get(`/tickets/${id}`, temp.token).expect(200);
      await post(`/members/${temp.membershipId}/deactivate`).expect(200);
      const second = await ask(c, { category: 'PAYMENT' });
      expect((await row(second.id)).assigneeId).toBeNull();
      // Their old ticket counts as unassigned, and replies go to everyone who can take it.
      const free = (await get('/tickets?view=unassigned&limit=200').expect(200)).body.data.map((x: { id: string }) => x.id);
      expect(free).toEqual(expect.arrayContaining([id, second.id]));
      await post(`/portal/tickets/${id}/messages`, { message: 'Anyone there?' }, c.token).expect(201);
      expect(await notices(id, 'ticket.customer_replied')).toEqual([org.ownerMembershipId, boss.membershipId, crm.membershipId].sort());
    });

    it('set the deadlines of new tickets only, and 0 means none', async () => {
      const c = await customer();
      const old = await ask(c);
      const target = (firstResponseMinutes: number, resolveMinutes: number) => ({
        routes: [],
        targets: [{ priority: 'NORMAL', firstResponseMinutes, resolveMinutes }],
      });
      expect((await put('/tickets/settings', target(100, 50)).expect(422)).body.code).toBe('TARGET_ORDER');
      await put('/tickets/settings', target(0, 0)).expect(200);
      const fresh = await ask(c);
      expect(await row(fresh.id)).toMatchObject({ firstResponseDueAt: null, resolveDueAt: null });
      expect(await row(old.id)).toMatchObject({ firstResponseMinutes: 660, resolveMinutes: 3300 });
      await put('/tickets/settings', target(660, 3300)).expect(200);
      const routes = [{ category: 'OTHER', assigneeId: exec.membershipId }];
      expect((await put('/tickets/settings', { routes, targets: [] }).expect(422)).body.code).toBe('CANNOT_HANDLE_TICKETS');
      const twice = [{ category: 'OTHER', assigneeId: null }];
      await put('/tickets/settings', { routes: [...twice, ...twice], targets: [] }).expect(400);
      expect(await audits(org.org.id)).toContain('ticket.settings_changed');
    });
  });

  describe('the job', () => {
    it('reports each missed deadline once, to the assignee and the managers', async () => {
      const c = await customer();
      const { id } = await ask(c);
      await patch(`/tickets/${id}`, { assigneeId: crm.membershipId }, crm.token).expect(200);
      await jobs.runAll();
      expect(await notices(id, 'ticket.sla_breached')).toEqual([]);
      const past = new Date(Date.now() - 60_000);
      await set(id, { firstResponseDueAt: past, resolveDueAt: past });
      await Promise.all([jobs.runAll(), jobs.runAll()]);
      await jobs.runAll();
      const both = [org.ownerMembershipId, boss.membershipId, crm.membershipId].flatMap((m) => [m, m]);
      expect(await notices(id, 'ticket.sla_breached')).toEqual(both.sort());
      const events = await ownerTx(t, (tx) => tx.domainEvent.findMany({ where: { type: 'ticket.sla_breached', entityId: id } }));
      expect(events.map((e) => (e.data as { what: string }).what).sort()).toEqual(['resolution', 'response']);
    });

    it('closes a ticket a week after it was resolved, and not before', async () => {
      const c = await customer();
      const { id } = await ask(c);
      await resolve(id).expect(200);
      await jobs.runAll();
      expect((await row(id)).status).toBe('RESOLVED');
      await jobs.runAll(new Date(Date.now() + 7 * DAY + 60_000));
      expect((await row(id)).status).toBe('CLOSED');
      const seen = (await get(`/portal/tickets/${id}`, c.token).expect(200)).body.data;
      expect(seen.messages.at(-1)).toMatchObject({ kind: 'CLOSURE', mine: false });
      expect(seen.allowed).toEqual({ reply: false, rate: true }); // it can still be rated
    });
  });

  it('follows the person when leads are merged', async () => {
    const c = await customer();
    const second = await lead();
    const k = await raise(second);
    await post(`/leads/${c.leadId}/merge`, { otherLeadId: second }).expect(200);
    expect(await row(k.id)).toMatchObject({ leadId: c.leadId });
    expect((await get('/portal/tickets', c.token).expect(200)).body.data.map((x: { id: string }) => x.id)).toEqual([k.id]);
    expect((await post(`/leads/${second}/tickets`, request(), crm.token).expect(422)).body.code).toBe('LEAD_MERGED');
  });

  it('keeps organizations apart, in the API and in the database', async () => {
    const c = await customer();
    const { id } = await ask(c);
    const x = other.token;
    const calls = [
      get(`/tickets/${id}`, x),
      patch(`/tickets/${id}`, { subject: 'Hijack' }, x),
      reply(id, {}, x),
      post(`/tickets/${id}/status`, { status: 'IN_PROGRESS' }, x),
      resolve(id, x),
      post(`/tickets/${id}/reopen`, { message: 'Hijack' }, x),
      post(`/tickets/${id}/close`, { message: 'Hijack' }, x),
      post(`/leads/${c.leadId}/tickets`, request(), x),
    ];
    for (const call of calls) expect((await call).status).toBe(404);
    expect((await get('/tickets', x).expect(200)).body.data).toEqual([]);
    const app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
    await app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${other.org.id}, true)`;
      expect(await tx.ticket.count()).toBe(0);
      expect(await tx.ticketMessage.count()).toBe(0);
      expect(await tx.ticketAttachment.count()).toBe(0);
      expect(await tx.ticketCategoryRoute.count()).toBe(0);
      expect(await tx.ticketSlaTarget.count()).toBe(0);
    });
    // What was said cannot be changed or removed by the application.
    for (const sql of [
      `UPDATE ticket_messages SET body = 'x'`,
      'DELETE FROM ticket_messages',
      'DELETE FROM tickets',
      'UPDATE tickets SET number = 1',
    ])
      await expect(app.$executeRawUnsafe(sql)).rejects.toThrow(/permission denied/);
    await app.$disconnect();
  });

  it('keeps staff and customer sign-ins apart', async () => {
    const c = await customer();
    await get('/tickets', c.token).expect(401);
    await get('/portal/tickets').expect(401);
    await t.http().get(`${api}/portal/tickets`).expect(401);
  });

  describe('authorization matrix', () => {
    const text = { message: 'Test text' };
    const routes: [string, PermissionKey, (token: string) => Promise<number>][] = [
      ['GET /tickets', 'ticket:read', async (k) => (await get('/tickets', k)).status],
      ['GET /tickets/summary', 'ticket:read', async (k) => (await get('/tickets/summary', k)).status],
      ['GET /tickets/options', 'ticket:manage', async (k) => (await get('/tickets/options', k)).status],
      ['GET /tickets/settings', 'ticket:configure', async (k) => (await get('/tickets/settings', k)).status],
      ['PUT /tickets/settings', 'ticket:configure', async (k) => (await put('/tickets/settings', { routes: [], targets: [] }, k)).status],
      ['GET /tickets/files/:id/content', 'ticket:read', async (k) => (await get(`/tickets/files/${uuid}/content`, k)).status],
      ['GET /tickets/:id', 'ticket:read', async (k) => (await get(`/tickets/${uuid}`, k)).status],
      ['PATCH /tickets/:id', 'ticket:manage', async (k) => (await patch(`/tickets/${uuid}`, {}, k)).status],
      ['POST /tickets/:id/messages', 'ticket:manage', async (k) => (await reply(uuid, {}, k)).status],
      [
        'POST /tickets/:id/status',
        'ticket:manage',
        async (k) => (await post(`/tickets/${uuid}/status`, { status: 'IN_PROGRESS' }, k)).status,
      ],
      ['POST /tickets/:id/resolve', 'ticket:manage', async (k) => (await resolve(uuid, k)).status],
      ['POST /tickets/:id/reopen', 'ticket:manage', async (k) => (await post(`/tickets/${uuid}/reopen`, text, k)).status],
      ['POST /tickets/:id/close', 'ticket:manage', async (k) => (await post(`/tickets/${uuid}/close`, text, k)).status],
      ['POST /leads/:id/tickets', 'ticket:manage', async (k) => (await post(`/leads/${uuid}/tickets`, request(), k)).status],
    ];

    it.each(SYSTEM_ROLES.map((r) => [r.key, r] as const))('%s', async (key, role) => {
      let token = org.token;
      if (key !== 'org_owner') {
        await addMember(t, org.token, 'support', [key], `matrix-${key}@support.test`);
        token = await login(t, `matrix-${key}@support.test`, undefined, 'support');
      }
      for (const [name, needs, run] of routes) expect([name, (await run(token)) !== 403]).toEqual([name, role.permissions.includes(needs)]);
    });

    it('needs sign-in everywhere', async () => {
      for (const [, , run] of routes) expect(await run('nope')).toBe(401);
    });
  });
});
