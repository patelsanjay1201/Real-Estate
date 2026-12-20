import { PrismaClient, SYSTEM_ROLES } from '@reos/db';
import { createServer, type Server } from 'node:http';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9197${String(40_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

type Reply = { status?: number; content?: string; toolCalls?: { name: string; arguments: unknown }[] };
type ChatRequest = {
  model: string;
  tools?: { type: string; function: { name: string } }[];
  messages: { role: string; content: string; tool_name?: string; tool_calls?: unknown[] }[];
};

/**
 * A stand-in for Ollama's POST /api/chat with tool calling, in the documented shape: tool calls come back
 * as message.tool_calls[].function { name, arguments (an object) }. It replies with what the test queued.
 */
class FakeOllama {
  server!: Server;
  replies: Reply[] = [];
  requests: ChatRequest[] = [];
  start() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += String(c)));
      req.on('end', () => {
        this.requests.push(JSON.parse(body));
        const r = this.replies.shift() ?? { content: 'Nothing to report.' };
        res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            r.status && r.status >= 400
              ? { error: 'model "test-model" not found, try pulling it first' }
              : {
                  model: 'test-model',
                  created_at: new Date().toISOString(),
                  message: {
                    role: 'assistant',
                    content: r.content ?? '',
                    ...(r.toolCalls
                      ? { tool_calls: r.toolCalls.map((c, index) => ({ type: 'function', function: { index, ...c } })) }
                      : {}),
                  },
                  done: true,
                },
          ),
        );
      });
    });
    return new Promise<void>((ok) => this.server.listen(47813, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => this.server.close(() => ok()));
  }
  /** The tool results the API sent back to the model in the last request. */
  toolResults() {
    return this.requests.at(-1)!.messages.filter((m) => m.role === 'tool');
  }
}

describe('AI business assistant', () => {
  let t: TestApp;
  const ollama = new FakeOllama();
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: { membershipId: string; token: string };
  let exec2: { membershipId: string; token: string };
  let presales: { membershipId: string; token: string };
  let finance: { membershipId: string; token: string };
  let mine: string;
  let theirs: string;
  let otherOrgLead: string;

  async function newLead(token: string, fullName: string, extra: Record<string, unknown> = {}) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({
        source: 'PORTAL_99ACRES',
        contact: { fullName, phone: phone(), email: `${fullName.split(' ')[0].toLowerCase()}.private@example.com` },
        budgetMaxMinor: '450000000',
        requirements: 'Wants a 2BHK near the metro',
        ...extra,
      })
      .expect(201);
    return r.body.data.id as string;
  }
  const ask = (token: string, question: string, conversationId?: string) =>
    t
      .http()
      .post(conversationId ? `${api}/assistant/conversations/${conversationId}/messages` : `${api}/assistant/conversations`)
      .auth(token, bearer)
      .send({ question });
  const answerOf = (r: { body: { data: { messages: { role: string }[] } } }) =>
    r.body.data.messages.find((m) => m.role === 'ASSISTANT') as unknown as {
      content: string;
      status: string;
      origin: string;
      unverified: string[];
      model: string;
      toolCalls: { name: string; arguments: unknown; ok: boolean; ignored?: string[]; result: Record<string, unknown> }[];
    };

  beforeAll(async () => {
    await ollama.start();
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'asst');
    other = await newOrg(t, 'asst-other');
    exec = await addMember(t, org.token, 'asst', ['sales_executive'], 'exec@asst.test');
    exec2 = await addMember(t, org.token, 'asst', ['sales_executive'], 'exec2@asst.test');
    presales = await addMember(t, org.token, 'asst', ['presales'], 'presales@asst.test');
    finance = await addMember(t, org.token, 'asst', ['finance'], 'finance@asst.test');
    mine = await newLead(exec.token, 'Meera Shah');
    theirs = await newLead(exec2.token, 'Arjun Rao');
    otherOrgLead = await newLead(other.token, 'Outside Person');
  });
  afterAll(async () => {
    await t.close();
    await ollama.stop();
  });
  beforeEach(async () => {
    ollama.replies = [];
    ollama.requests = [];
    await resetRateLimits();
  });

  describe('status', () => {
    it('reports the model and offers only the tools the member has every permission for', async () => {
      const own = await t.http().get(`${api}/assistant/status`).auth(org.token, bearer).expect(200);
      expect(own.body.data).toMatchObject({ connected: true, provider: 'ollama', model: 'test-model', questionsPerHour: 30 });
      expect(own.body.data.tools).toEqual([
        'find_leads',
        'get_lead',
        'list_tasks',
        'list_projects',
        'project_inventory',
        'analytics_overview',
      ]);
      const ps = await t.http().get(`${api}/assistant/status`).auth(presales.token, bearer).expect(200);
      expect(ps.body.data.tools).toEqual(['find_leads', 'get_lead', 'list_tasks', 'list_projects', 'project_inventory']);
      const fin = await t.http().get(`${api}/assistant/status`).auth(finance.token, bearer).expect(200);
      expect(fin.body.data.tools).toEqual(['list_tasks', 'list_projects', 'project_inventory']);
    });
  });

  describe('answering through tools', () => {
    it('calls a tool, gives the model its result and stores the answer as AI output with what it read', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'find_leads', arguments: { owner: 'me' } }] },
        { content: 'You have 1 open lead: Meera Shah from 99acres, budget up to ₹45,00,000 (45 lakh).' },
      );
      const r = await ask(exec.token, 'Which leads do I have?').expect(201);
      const a = answerOf(r);
      expect(a).toMatchObject({ status: 'ANSWERED', origin: 'AI_GENERATED', unverified: [], model: 'ollama/test-model' });
      expect(a.content).toContain('Meera Shah');
      expect(a.toolCalls).toHaveLength(1);
      expect(a.toolCalls[0]).toMatchObject({ name: 'find_leads', arguments: { owner: 'me' }, ok: true });
      expect(r.body.data.title).toBe('Which leads do I have?');

      // First request: the system rules, stage keys and the offered tools.
      const first = ollama.requests[0];
      expect(first.messages[0].role).toBe('system');
      expect(first.messages[0].content).toContain('Never guess or invent prices');
      expect(first.messages[0].content).toContain('new_inquiry (New inquiry)');
      expect(first.tools!.map((x) => x.function.name)).not.toContain('analytics_overview');
      // Second request: the tool result, with the lead but without phone numbers or email addresses.
      const [result] = ollama.toolResults();
      expect(result.tool_name).toBe('find_leads');
      expect(result.content).toContain('Meera Shah');
      expect(result.content).toContain('₹45,00,000 (45 lakh)');
      expect(result.content).not.toMatch(/\+91|private@example/);
      expect(ollama.requests[1].messages.find((m) => m.role === 'assistant')!.tool_calls).toHaveLength(1);

      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { organizationId: org.org.id, action: 'assistant.asked', entityId: r.body.data.id } }),
      );
      expect(audit!.after).toMatchObject({ status: 'ANSWERED', tools: [{ name: 'find_leads', ok: true }], unverified: 0 });
      expect(JSON.stringify(audit!.after)).not.toContain('Meera');
    });

    it('lists numbers in the answer that no tool returned, so a person checks them', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'find_leads', arguments: { owner: 'me' } }] },
        { content: 'You have 7 leads worth ₹3.2 crore, and 1 is from 99acres.' },
      );
      const a = answerOf(await ask(exec.token, 'How is my pipeline?').expect(201));
      // The tool found 2 leads; "7 leads" disagrees with it, and 3.2 is in no result.
      expect(a.unverified).toEqual(['7 leads', '3.2']);
    });

    it('flags every number in an answer given without any tool', async () => {
      ollama.replies.push({ content: 'Prices at Skyline start at ₹62 lakh and 14 units are left.' });
      const a = answerOf(await ask(org.token, 'What do units at Skyline cost?').expect(201));
      expect(a.toolCalls).toEqual([]);
      expect(a.unverified).toEqual(['62', '14']);
    });

    it("keeps to the member's data scope", async () => {
      ollama.replies.push({ toolCalls: [{ name: 'find_leads', arguments: { status: 'all' } }] }, { content: 'Done.' });
      await ask(exec.token, 'All leads?').expect(201);
      const [own] = ollama.toolResults();
      expect(own.content).toContain('Meera Shah');
      expect(own.content).not.toContain('Arjun Rao');

      ollama.replies.push({ toolCalls: [{ name: 'find_leads', arguments: { status: 'all' } }] }, { content: 'Done.' });
      await ask(org.token, 'All leads?').expect(201);
      const [all] = ollama.toolResults();
      expect(all.content).toContain('Meera Shah');
      expect(all.content).toContain('Arjun Rao');
      expect(all.content).not.toContain('Outside Person');
    });

    it("treats another member's lead and another organization's lead as not found", async () => {
      ollama.replies.push(
        {
          toolCalls: [
            { name: 'get_lead', arguments: { leadId: theirs } },
            { name: 'get_lead', arguments: { leadId: otherOrgLead } },
            { name: 'get_lead', arguments: { leadId: mine } },
          ],
        },
        { content: 'Only Meera Shah could be found.' },
      );
      const a = answerOf(await ask(exec.token, 'Tell me about these leads').expect(201));
      expect(a.toolCalls.map((c) => [c.ok, (c.result as { error?: string }).error ?? null])).toEqual([
        [false, 'NOT_FOUND'],
        [false, 'NOT_FOUND'],
        [true, null],
      ]);
      const results = ollama.toolResults();
      expect(results[0].content).not.toContain('Arjun');
      expect(results[1].content).not.toContain('Outside');
      expect(results[2].content).toContain('Wants a 2BHK near the metro');
    });

    it('refuses a tool the member was not offered, even when the model names it', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'analytics_overview', arguments: { from: '2026-12-01', to: '2026-12-31' } }] },
        { content: 'I cannot see reports.' },
      );
      const a = answerOf(await ask(presales.token, 'How did December go?').expect(201));
      expect(a.toolCalls[0]).toMatchObject({ ok: false, result: { error: 'UNKNOWN_TOOL' } });
      expect(ollama.toolResults()[0].content).not.toMatch(/funnel|leads/);
    });

    it('has no tool that changes anything', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'move_stage', arguments: { leadId: mine, stage: 'closed_lost' } }] },
        { content: 'That must be done in the app.' },
      );
      const a = answerOf(await ask(org.token, 'Mark Meera as lost').expect(201));
      expect(a.toolCalls[0]).toMatchObject({ ok: false, result: { error: 'UNKNOWN_TOOL' } });
      const lead = await t.http().get(`${api}/leads/${mine}`).auth(org.token, bearer).expect(200);
      expect(lead.body.data.stage.key).toBe('new_inquiry');
    });

    it("checks the model's arguments with the same rules as the REST API", async () => {
      ollama.replies.push(
        {
          toolCalls: [
            { name: 'find_leads', arguments: { limit: 500 } },
            { name: 'find_leads', arguments: { owner: 'me', drop: 'table' } },
            { name: 'analytics_overview', arguments: { from: '01/12/2026', to: '2026-12-31' } },
            { name: 'get_lead', arguments: 'not an object' },
          ],
        },
        { toolCalls: [{ name: 'find_leads', arguments: { limit: 15, source: 'PORTAL_99ACRES' } }] },
        { content: 'Done.' },
      );
      const a = answerOf(await ask(org.token, 'Check arguments').expect(201));
      expect(a.toolCalls.map((c) => c.ok)).toEqual([false, true, false, false, true]);
      expect([0, 2, 3].map((i) => (a.toolCalls[i].result as { error: string }).error)).toEqual([
        'INVALID_ARGUMENTS',
        'INVALID_ARGUMENTS',
        'INVALID_ARGUMENTS',
      ]);
      // An argument that does not exist is left out, and the model is told; the rest still runs.
      expect(a.toolCalls[1].ignored).toEqual(['drop']);
      expect(a.toolCalls[1].result.ignoredArguments).toEqual(['drop']);
      expect((a.toolCalls[4].result as { leads: unknown[] }).leads).toHaveLength(2);
    });

    it('copes with what llama3.2 sends: made-up arguments and "null" for ones it leaves out', async () => {
      // The exact call llama3.2 made for "How many leads came in this month, and from which sources?".
      ollama.replies.push(
        {
          toolCalls: [
            { name: 'analytics_overview', arguments: { q: 'null', to: '2026-12-16', from: '2026-12-01', projectId: 'null' } },
            { name: 'find_leads', arguments: { q: '', source: 'None', owner: null, limit: 5 } },
          ],
        },
        { content: 'Here are the sources.' },
      );
      const a = answerOf(await ask(org.token, 'How many leads came in this month, and from which sources?').expect(201));
      expect(a.toolCalls.map((c) => c.ok)).toEqual([true, true]);
      expect(a.toolCalls[0].ignored).toEqual(['q', 'projectId']);
      expect(a.toolCalls[0].result).toHaveProperty('sources');
      expect(a.toolCalls[0].result).toHaveProperty('funnel');
      expect(a.toolCalls[1].ignored).toEqual(['q', 'source', 'owner']);
      // The model is told which arguments were left out, with the report itself.
      const sent = ollama.requests.at(-1)!.messages.filter((m) => m.role === 'tool');
      expect(sent[0].content).toContain('"ignoredArguments":["q","projectId"]');
      expect(sent[0].content).toContain('"sources"');
    });

    it('answers in plain words: labels, Indian dates, summaries with totals, no codes or ids', async () => {
      // llama3.2 gave a lead count that was not the number that came in, and used codes.
      ollama.replies.push(
        { toolCalls: [{ name: 'analytics_overview', arguments: { from: '2026-01-01', to: '2026-12-31' } }] },
        {
          content: 'There are 97 new leads from PORTAL_99ACRES and WEBSITE (id: 01a26902-8bcb-7751-8574-8b6d840403a6), now in new_inquiry.',
        },
      );
      const a = answerOf(await ask(org.token, 'How many leads came in this year, and from which sources?').expect(201));
      const result = a.toolCalls[0].result as {
        summary: string;
        sources: { source: string; leads: number }[];
        funnel: { created: number };
      };
      expect(result.summary).toMatch(new RegExp(`^${result.funnel.created} leads came in from 1 Jan 2026 to 31 Dec 2026\\. By source: `));
      expect(result.sources.map((x) => x.source)).toEqual(expect.arrayContaining(['99acres']));
      expect(JSON.stringify(result.sources)).not.toMatch(/PORTAL_|"WEBSITE"/);
      expect(a.content).toBe('There are 97 new leads from 99acres and Website, now in New inquiry.');
      expect(a.unverified).toEqual(['97 new leads']);
      // The counts used for the check are not sent to the model or shown as data.
      expect(result).not.toHaveProperty('counts');
      expect(ollama.toolResults()[0].content).toContain('"summary":"');
    });

    it('counts a merged lead once in the sources it reports, and names the merged-away source apart', async () => {
      const meta = await newLead(org.token, 'Sneha Merge', { source: 'META_ADS' });
      const call = await newLead(org.token, 'Sneha Merge Call', { source: 'INCOMING_CALL' });
      await t.http().post(`${api}/leads/${call}/merge`).auth(org.token, bearer).send({ otherLeadId: meta }).expect(200);
      ollama.replies.push({ toolCalls: [{ name: 'analytics_overview', arguments: { period: 'this_month' } }] }, { content: 'Done.' });
      const a = answerOf(await ask(org.token, 'How many leads came in this month, and from which sources?').expect(201));
      const result = a.toolCalls[0].result as {
        summary: string;
        funnel: { created: number };
        sources: { leads: number; merged: number }[];
      };
      // The per-source numbers in the summary add up to the leads that came in (the demo said 11 but listed 12).
      const bySource = /By source: ([^.]*)\./.exec(result.summary)![1];
      const listed = bySource.split(', ').reduce((n, part) => n + Number(part.split(' ').at(-1)), 0);
      expect(listed).toBe(result.funnel.created);
      expect(result.sources.reduce((n, x) => n + x.leads, 0)).toBe(result.funnel.created);
      // The merged inquiry keeps its source, reported separately and not counted again.
      expect(result.summary).toContain('1 inquiry merged into another lead (not counted again): Meta Ads 1.');
    });

    it('describes projects, tasks and leads in plain words', async () => {
      ollama.replies.push(
        {
          toolCalls: [
            { name: 'list_projects', arguments: {} },
            { name: 'find_leads', arguments: {} },
            { name: 'list_tasks', arguments: { assignee: 'all' } },
          ],
        },
        { content: 'Done.' },
      );
      const a = answerOf(await ask(org.token, 'Overview please').expect(201));
      const [projects, leads, tasks] = a.toolCalls.map((c) => c.result as { summary: string } & Record<string, unknown>);
      expect(projects.summary).toMatch(/^(\d+ projects?: |No projects match\.)/);
      expect(JSON.stringify(projects)).not.toMatch(/"(LAUNCHED|PRE_LAUNCH|PLANNED)"/);
      expect(leads.summary).toMatch(/^(\d+ leads?|More than \d+ leads match \(showing the first \d+\)): /);
      expect(JSON.stringify(leads)).not.toMatch(/"source":"[A-Z_]+"/);
      expect(tasks.summary).toMatch(/open tasks?|No open tasks match/);
      // Dates read like 16 Dec 2026, 4:30 pm, never 2026-12-16 16:30.
      expect(JSON.stringify(leads)).toMatch(/"cameIn":"\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [ap]m"/);
      expect(JSON.stringify(leads)).not.toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    });

    it('still refuses a required argument sent as "null"', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'analytics_overview', arguments: { from: 'null', to: '2026-12-16' } }] },
        { content: 'I could not find that.' },
      );
      const a = answerOf(await ask(org.token, 'Leads this month?').expect(201));
      expect(a.toolCalls[0]).toMatchObject({ ok: false, ignored: ['from'], result: { error: 'INVALID_ARGUMENTS' } });
    });

    describe('names where an id belongs (what llama3.2 sends)', () => {
      beforeAll(async () => {
        // Two projects whose names share a word, one with towers and units, and one in the other organization.
        const make = (orgId: string, name: string, city: string) =>
          ownerTx(t, async (tx) => {
            const company = await tx.company.upsert({
              where: { organizationId_name: { organizationId: orgId, name: 'Names Builders' } },
              create: { organizationId: orgId, name: 'Names Builders' },
              update: {},
            });
            return tx.project.create({ data: { organizationId: orgId, companyId: company.id, name, city } });
          });
        const p = await make(org.org.id, 'Skyline Residency', 'Pune');
        await make(org.org.id, 'Skyline Heights', 'Mumbai');
        await make(other.org.id, 'Hidden Towers', 'Delhi');
        await ownerTx(t, async (tx) => {
          const base = { organizationId: org.org.id, projectId: p.id };
          const type = await tx.unitType.create({ data: { ...base, name: '2 BHK', category: 'APARTMENT', bedrooms: 2 } });
          const a = await tx.tower.create({ data: { ...base, name: 'Tower A', floors: 12 } });
          const b = await tx.tower.create({ data: { ...base, name: 'Tower B', floors: 10 } });
          await tx.tower.create({ data: { ...base, name: 'Tower C' } });
          const unit = (towerId: string | null, n: string, status: 'AVAILABLE' | 'BLOCKED' = 'AVAILABLE') => ({
            ...base,
            towerId,
            unitTypeId: type.id,
            unitNumber: n,
            carpetAreaSqft: 850,
            status,
            ...(status === 'BLOCKED' ? { blockedReason: 'Held back by management' } : {}),
          });
          await tx.unit.createMany({
            data: [unit(a.id, 'A-101'), unit(a.id, 'A-102'), unit(a.id, 'A-103', 'BLOCKED'), unit(b.id, 'B-101'), unit(null, 'V-1')],
          });
        });
      });

      it('answers "how many towers or units in Skyline Residency" from the project name', async () => {
        // The exact call llama3.2 made, which used to fail with "projectId must be an id from list_projects".
        ollama.replies.push(
          { toolCalls: [{ name: 'project_inventory', arguments: { projectId: 'Skyline Residency' } }] },
          { content: 'Skyline Residency has 3 towers and 5 units: Tower A 3 units, Tower B 1 unit.' },
        );
        const a = answerOf(await ask(org.token, 'how many tower or unit in Skyline Residency').expect(201));
        expect(a.toolCalls[0].ok).toBe(true);
        const r = a.toolCalls[0].result;
        expect(r.summary).toBe(
          'Skyline Residency has 3 towers (Tower A 3 units, Tower B 1 unit, Tower C 0 units) and 5 units in all: Available 4, Blocked 1. ' +
            '5 units have no list price yet.',
        );
        expect(r).toMatchObject({ towerCount: 3, total: 5, unitsWithoutTower: 1 });
        expect(r.towers).toEqual([
          { name: 'Tower A', floors: 12, units: 3 },
          { name: 'Tower B', floors: 10, units: 1 },
          { name: 'Tower C', floors: null, units: 0 },
        ]);
        // The tower and unit counts in the answer match the data, so none is flagged.
        expect(a.unverified).toEqual([]);
      });

      it('flags a wrong tower count', async () => {
        ollama.replies.push(
          { toolCalls: [{ name: 'project_inventory', arguments: { projectId: 'skyline  residency' } }] },
          { content: 'Skyline Residency has 4 towers.' },
        );
        const a = answerOf(await ask(org.token, 'Towers in Skyline Residency?').expect(201));
        expect(a.toolCalls[0].ok).toBe(true);
        expect(a.unverified).toEqual(['4 towers']);
      });

      it('matches names whatever the case, spacing or a partial name with one match', async () => {
        ollama.replies.push(
          {
            toolCalls: [
              { name: 'project_inventory', arguments: { projectId: 'SKYLINE RESIDENCY' } },
              { name: 'project_inventory', arguments: { projectId: 'heights' } },
              { name: 'find_leads', arguments: { projectId: 'Skyline Residency', status: 'all' } },
              { name: 'analytics_overview', arguments: { from: '2026-01-01', to: '2026-12-31', projectId: 'Skyline Residency' } },
            ],
          },
          { content: 'Done.' },
        );
        const a = answerOf(await ask(org.token, 'Skyline details').expect(201));
        expect(a.toolCalls.map((c) => c.ok)).toEqual([true, true, true, true]);
        expect(a.toolCalls[0].result.project).toBe('Skyline Residency');
        expect(a.toolCalls[1].result.project).toBe('Skyline Heights');
        expect(a.toolCalls[2].result.leads).toEqual([]);
      });

      it('asks "which one?" when several projects match, and says plainly when none does', async () => {
        ollama.replies.push(
          {
            toolCalls: [
              { name: 'project_inventory', arguments: { projectId: 'Skyline' } },
              { name: 'project_inventory', arguments: { projectId: 'Hidden Towers' } },
              { name: 'project_inventory', arguments: { projectId: 'Sunrise Park' } },
            ],
          },
          { content: 'Which Skyline project do you mean?' },
        );
        const a = answerOf(await ask(org.token, 'Units in Skyline?').expect(201));
        expect(a.toolCalls.map((c) => [c.ok, c.result.error])).toEqual([
          [false, 'WHICH_ONE'],
          [false, 'NOT_FOUND'],
          [false, 'NOT_FOUND'],
        ]);
        expect(a.toolCalls[0].result.message).toBe(
          'More than one project matches "Skyline": Skyline Residency (Pune), Skyline Heights (Mumbai). Ask the user which one.',
        );
        // Another organization's project is never found, and never named.
        expect(a.toolCalls[1].result.message).toMatch(/^There is no project called "Hidden Towers"\. The projects are: /);
        expect(JSON.stringify(a.toolCalls)).not.toContain('Delhi');
        expect(
          ollama
            .toolResults()
            .map((m) => m.content)
            .join(),
        ).not.toMatch(/Hidden Towers"\)|Delhi/);
      });

      it('finds a lead by name within the member’s own data scope', async () => {
        ollama.replies.push(
          {
            toolCalls: [
              { name: 'get_lead', arguments: { leadId: 'meera shah' } },
              { name: 'get_lead', arguments: { leadId: 'Arjun Rao' } },
              { name: 'get_lead', arguments: { leadId: 'Outside Person' } },
            ],
          },
          { content: 'Only Meera Shah could be found.' },
        );
        const a = answerOf(await ask(exec.token, 'Tell me about Meera, Arjun and Outside').expect(201));
        expect(a.toolCalls.map((c) => [c.ok, c.result.error ?? null])).toEqual([
          [true, null],
          [false, 'NOT_FOUND'],
          [false, 'NOT_FOUND'],
        ]);
        expect((a.toolCalls[0].result.lead as { name: string }).name).toBe('Meera Shah');
        const sent = ollama.toolResults().map((m) => m.content);
        expect(sent[1]).not.toContain('2BHK');
        expect(sent[2]).not.toContain('2BHK');
      });

      it('asks which lead when the same name came in twice', async () => {
        const twin = await newLead(org.token, 'Kiran Desai');
        await newLead(org.token, 'Kiran Desai');
        ollama.replies.push({ toolCalls: [{ name: 'get_lead', arguments: { leadId: 'Kiran Desai' } }] }, { content: 'Which Kiran?' });
        const a = answerOf(await ask(org.token, 'Tell me about Kiran Desai').expect(201));
        expect(a.toolCalls[0]).toMatchObject({ ok: false, result: { error: 'WHICH_ONE' } });
        expect(a.toolCalls[0].result.message).toMatch(
          /^More than one lead matches "Kiran Desai": Kiran Desai \(.+\), Kiran Desai \(.+\)\. Ask the user which one\.$/,
        );
        expect(JSON.stringify(a.toolCalls[0].result.matches)).toContain(twin);
      });
    });

    it('answers with analytics, money as people read it', async () => {
      ollama.replies.push(
        { toolCalls: [{ name: 'analytics_overview', arguments: { from: '2026-01-01', to: '2026-12-31' } }] },
        { content: 'Here is the year.' },
      );
      const a = answerOf(await ask(org.token, 'How did this year go?').expect(201));
      expect(a.toolCalls[0].result).toHaveProperty('funnel');
      expect(a.toolCalls[0].ok).toBe(true);
      expect(JSON.stringify(a.toolCalls[0].result)).not.toContain('amountMinor');
    });

    it('stops after four rounds of tools and makes the model answer without tools', async () => {
      for (let i = 0; i < 4; i++) ollama.replies.push({ toolCalls: [{ name: 'list_tasks', arguments: {} }] });
      ollama.replies.push({ content: 'You have no open tasks.' });
      const a = answerOf(await ask(exec.token, 'Tasks?').expect(201));
      expect(a.status).toBe('ANSWERED');
      expect(a.toolCalls).toHaveLength(4);
      expect(ollama.requests).toHaveLength(5);
      expect(ollama.requests[4].tools).toEqual([]);
    });

    it('caps the tool calls in one round', async () => {
      ollama.replies.push(
        { toolCalls: Array.from({ length: 7 }, () => ({ name: 'list_projects', arguments: {} })) },
        { content: 'No projects yet.' },
      );
      const a = answerOf(await ask(org.token, 'Projects?').expect(201));
      expect(a.toolCalls).toHaveLength(4);
    });

    it('does not show an answer when every tool call failed, so no numbers are made up (F-29)', async () => {
      // What llama3.2 did on the Mac run: bad arguments, then an answer with numbers anyway.
      ollama.replies.push(
        { toolCalls: [{ name: 'analytics_overview', arguments: { from: 'this week', to: 'today' } }] },
        { content: '5 new inquiries this week, mostly from MagicBricks and Website, and Skyline Residency has the most.' },
      );
      const r = await ask(org.token, 'How many leads came in this week, from which sources?').expect(201);
      const a = answerOf(r);
      expect(a.status).toBe('FAILED');
      expect(a.content).toMatch(/^I could not read the data needed to answer this, so I will not guess/);
      expect(a.content).not.toMatch(/5|MagicBricks/);
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { action: 'assistant.asked', entityId: r.body.data.id }, orderBy: { id: 'desc' } }),
      );
      expect((audit!.after as { failure: string }).failure).toBe('No data could be read: INVALID_ARGUMENTS');
      // One good call among failed ones is enough to answer.
      ollama.replies.push(
        {
          toolCalls: [
            { name: 'analytics_overview', arguments: { from: 'this week' } },
            { name: 'find_leads', arguments: { limit: 5 } },
          ],
        },
        { content: 'Here are your leads.' },
      );
      expect(answerOf(await ask(org.token, 'Show leads').expect(201)).status).toBe('ANSWERED');
    });

    it('takes a period name instead of dates for the report (F-29)', async () => {
      ollama.replies.push({ toolCalls: [{ name: 'analytics_overview', arguments: { period: 'this_month' } }] }, { content: 'Here it is.' });
      const a = answerOf(await ask(org.token, 'How was this month?').expect(201));
      expect(a.toolCalls[0].ok).toBe(true);
      expect(JSON.stringify(a.toolCalls[0].result)).toMatch(/came in from/);
      ollama.replies.push({ toolCalls: [{ name: 'analytics_overview', arguments: { period: 'fortnight' } }] }, { content: 'x' });
      const b = answerOf(await ask(org.token, 'And the fortnight?').expect(201));
      expect(b.toolCalls[0]).toMatchObject({ ok: false, result: { error: 'INVALID_ARGUMENTS' } });
    });

    it('stores a failed answer when the model fails, without inventing one', async () => {
      ollama.replies.push({ status: 404 });
      const r = await ask(org.token, 'Anything?').expect(201);
      const a = answerOf(r);
      expect(a.status).toBe('FAILED');
      // People see a plain message; the technical reason goes to the audit record.
      expect(a.content).toBe('The assistant could not answer just now. Please try again in a minute.');
      const audit = await ownerTx(t, (tx) =>
        tx.auditLog.findFirst({ where: { action: 'assistant.asked', entityId: r.body.data.id }, orderBy: { id: 'desc' } }),
      );
      expect((audit!.after as { failure: string }).failure).toMatch(/^The model refused/);
      ollama.replies.push({ content: '   ' });
      expect(answerOf(await ask(org.token, 'Anything else?').expect(201))).toMatchObject({ status: 'FAILED' });
    });
  });

  describe('conversations', () => {
    it('sends earlier questions and answers with a follow-up, but not failed answers', async () => {
      ollama.replies.push({ content: 'You have 1 lead.' });
      const first = await ask(exec.token, 'How many leads do I have?').expect(201);
      const id = first.body.data.id as string;
      ollama.replies.push({ status: 404 });
      await ask(exec.token, 'And yesterday?', id).expect(201);
      ollama.replies.push({ content: 'Meera Shah.' });
      const r = await ask(exec.token, 'Who is it?', id).expect(201);
      expect(r.body.data.id).toBe(id);
      const sent = ollama.requests.at(-1)!.messages.map((m) => `${m.role}:${m.content}`);
      expect(sent.slice(1)).toEqual([
        'user:How many leads do I have?',
        'assistant:You have 1 lead.',
        'user:And yesterday?',
        'user:Who is it?',
      ]);
      const full = await t.http().get(`${api}/assistant/conversations/${id}`).auth(exec.token, bearer).expect(200);
      expect(full.body.data.messages.map((m: { role: string; status: string | null }) => `${m.role}:${m.status}`)).toEqual([
        'USER:null',
        'ASSISTANT:ANSWERED',
        'USER:null',
        'ASSISTANT:FAILED',
        'USER:null',
        'ASSISTANT:ANSWERED',
      ]);
    });

    it("keeps conversations private: another member's or organization's is not found", async () => {
      ollama.replies.push({ content: 'Private.' });
      const r = await ask(exec.token, 'My private question').expect(201);
      const id = r.body.data.id as string;
      await t.http().get(`${api}/assistant/conversations/${id}`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/assistant/conversations/${id}`).auth(org.token, bearer).expect(404);
      await t.http().get(`${api}/assistant/conversations/${id}`).auth(other.token, bearer).expect(404);
      await ask(exec2.token, 'Follow up', id).expect(404);
      await ask(other.token, 'Follow up', id).expect(404);
      expect(ollama.requests).toHaveLength(1);

      const list = await t.http().get(`${api}/assistant/conversations`).auth(exec2.token, bearer).expect(200);
      expect(list.body.data.map((c: { id: string }) => c.id)).not.toContain(id);
      const own = await t.http().get(`${api}/assistant/conversations`).auth(exec.token, bearer).expect(200);
      expect(own.body.data[0]).toMatchObject({ id, title: 'My private question' });
    });

    it('validates questions', async () => {
      await ask(org.token, 'x').expect(400);
      await ask(org.token, 'y'.repeat(1001)).expect(400);
      await t
        .http()
        .post(`${api}/assistant/conversations`)
        .auth(org.token, bearer)
        .send({ question: 'Hi there', model: 'gpt' })
        .expect(400);
      await t.http().get(`${api}/assistant/conversations/not-an-id`).auth(org.token, bearer).expect(400);
      expect(ollama.requests).toHaveLength(0);
    });

    it('limits questions per member per hour', async () => {
      const limited = await addMember(t, org.token, 'asst', ['presales'], 'busy@asst.test');
      await ownerTx(t, async (tx) => {
        const c = await tx.assistantConversation.create({
          data: { organizationId: org.org.id, memberId: limited.membershipId, title: 'Busy' },
        });
        await tx.assistantMessage.createMany({
          data: Array.from({ length: 30 }, () => ({
            organizationId: org.org.id,
            conversationId: c.id,
            role: 'USER' as const,
            content: 'q',
          })),
        });
      });
      const r = await ask(limited.token, 'One more?').expect(429);
      expect(r.body.code).toBe('ASSISTANT_LIMIT');
      expect(ollama.requests).toHaveLength(0);
      // Others are not affected.
      await ask(exec2.token, 'Mine still works?').expect(201);
    });

    it('keeps questions and answers append-only for the application role', async () => {
      const app = new PrismaClient({ datasourceUrl: process.env.APP_DATABASE_URL });
      try {
        for (const sql of [`UPDATE assistant_messages SET content = 'tampered'`, `DELETE FROM assistant_messages`]) {
          await expect(
            app.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT set_config('app.current_org', ${org.org.id}, true)`;
              await tx.$executeRawUnsafe(sql);
            }),
          ).rejects.toThrow(/permission denied/);
        }
      } finally {
        await app.$disconnect();
      }
    });

    it('refuses a stored answer that breaks the message rules', async () => {
      await expect(
        ownerTx(t, async (tx) => {
          const c = await tx.assistantConversation.create({
            data: { organizationId: org.org.id, memberId: org.ownerMembershipId, title: 'x' },
          });
          await tx.assistantMessage.create({
            data: { organizationId: org.org.id, conversationId: c.id, role: 'USER', content: 'q', status: 'ANSWERED' },
          });
        }),
      ).rejects.toThrow(/assistant_messages_status/);
    });
  });
});

describe('Assistant authorization matrix', () => {
  let t: TestApp;
  const ollama = new FakeOllama();
  const tokens = new Map<string, string>();
  let conversations = new Map<string, string>();
  type Call = { name: string; run: (token: string, role: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    { name: 'GET /assistant/status', run: (tk) => status(t.http().get(`${api}/assistant/status`).auth(tk, bearer)) },
    { name: 'GET /assistant/conversations', run: (tk) => status(t.http().get(`${api}/assistant/conversations`).auth(tk, bearer)) },
    {
      name: 'POST /assistant/conversations',
      run: async (tk, role) => {
        const r = await t.http().post(`${api}/assistant/conversations`).auth(tk, bearer).send({ question: 'Hello there' });
        if (r.status === 201) conversations.set(role, r.body.data.id);
        return r.status === 201 ? 200 : r.status;
      },
    },
    {
      name: 'GET /assistant/conversations/:id',
      run: (tk, role) =>
        status(
          t
            .http()
            .get(`${api}/assistant/conversations/${conversations.get(role)}`)
            .auth(tk, bearer),
        ),
    },
    {
      name: 'POST /assistant/conversations/:id/messages',
      run: async (tk, role) => {
        const r = await t
          .http()
          .post(`${api}/assistant/conversations/${conversations.get(role)}/messages`)
          .auth(tk, bearer)
          .send({ question: 'And again' });
        return r.status === 201 ? 200 : r.status;
      },
    },
  ];

  beforeAll(async () => {
    await ollama.start();
    t = await createTestApp();
    await resetDatabase(t);
    const owner = await newOrg(t, 'asst-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'asst-matrix', [role.key], `${role.key}@asst-matrix.test`)).token);
    }
    conversations = new Map();
  });
  afterAll(async () => {
    await t.close();
    await ollama.stop();
  });
  beforeEach(() => resetRateLimits());

  // In order per role: the conversation created by the POST case is used by the cases after it.
  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes('assistant:use')] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!, roleKey);
    if (allowed) expect(code).toBe(200);
    else expect(code).toBe(403);
  });
});
