import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SYSTEM_ROLES, type PermissionKey } from '@reos/db';
import { addMember, createTestApp, newOrg, ownerTx, resetDatabase, resetRateLimits, TestApp } from './harness';
import { inventory, PRICE } from './booking-fixture';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
const phone = () => `+9196${String(50_000_000 + ++seq * 7919 + (Date.now() % 1000) * 10_000).slice(-8)}`;

/** Small real files of each allowed type (just their signatures plus some bytes). */
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('1 0 obj << >> endobj\n%%EOF\n')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(32, 1)]);

type Member = { membershipId: string; token: string };

describe('Customer documents', () => {
  let t: TestApp;
  let org: Awaited<ReturnType<typeof newOrg>>;
  let other: Awaited<ReturnType<typeof newOrg>>;
  let exec: Member;
  let exec2: Member;
  let finance: Member;
  let checker: Member;

  async function lead(token = exec.token) {
    const r = await t
      .http()
      .post(`${api}/leads`)
      .auth(token, bearer)
      .send({ source: 'WALK_IN', contact: { fullName: `Buyer ${++seq}`, phone: phone() } })
      .expect(201);
    return r.body.data.id as string;
  }
  const upload = (
    leadId: string,
    file: Buffer | null,
    fields: Record<string, string> = { category: 'PAN' },
    token = exec.token,
    name = 'pan card.pdf',
  ) => {
    const req = t.http().post(`${api}/leads/${leadId}/documents`).auth(token, bearer);
    for (const [k, v] of Object.entries(fields)) void req.field(k, v);
    if (file) void req.attach('file', file, name);
    return req;
  };
  const act = (id: string, path: string, token: string, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}/documents/${id}/${path}`).auth(token, bearer).send(body);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDatabase(t);
    org = await newOrg(t, 'doc');
    other = await newOrg(t, 'doc-other');
    exec = await addMember(t, org.token, 'doc', ['sales_executive'], 'exec@doc.test');
    exec2 = await addMember(t, org.token, 'doc', ['sales_executive'], 'exec2@doc.test');
    finance = await addMember(t, org.token, 'doc', ['finance'], 'finance@doc.test');
    // An organization-wide reviewer (like a CRM head) who also approves bookings.
    await t
      .http()
      .post(`${api}/roles`)
      .auth(org.token, bearer)
      .send({
        key: 'reviewer',
        name: 'Reviewer',
        scope: 'ORGANIZATION',
        permissions: [
          'lead:read',
          'document:read',
          'document:verify',
          'booking:read',
          'booking:approve',
          'price:read',
          'price:approve',
          'project:read',
          'unit:read',
          'onboarding:read',
        ],
      })
      .expect(201);
    checker = await addMember(t, org.token, 'doc', ['reviewer'], 'reviewer@doc.test');
  });
  beforeEach(() => resetRateLimits());
  afterAll(() => t.close());

  describe('uploading', () => {
    it('stores the file and its record: type from the bytes, safe name, size, checksum, timeline and audit', async () => {
      const id = await lead();
      const r = await upload(id, PDF, { category: 'PAN', note: 'Self-attested' }, exec.token, '../../etc/pan "card".PNG').expect(201);
      expect(r.body.data).toMatchObject({
        leadId: id,
        category: 'PAN',
        fileName: 'pan card.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
        note: 'Self-attested',
        status: 'UPLOADED',
        uploadedBy: { id: exec.membershipId },
        booking: null,
        onboardingStep: null,
      });
      expect(r.body.data.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.body.data).not.toHaveProperty('storageKey');
      const row = await ownerTx(t, (tx) => tx.document.findUniqueOrThrow({ where: { id: r.body.data.id } }));
      expect(row.storageProvider).toBe('local');
      expect(row.storageKey.startsWith(`${org.org.id}/${id}/`)).toBe(true);
      // The bytes are on disk under the key, unchanged.
      const onDisk = await readFile(join(process.env.STORAGE_LOCAL_DIR!, ...row.storageKey.split('/')));
      expect(onDisk.equals(PDF)).toBe(true);
      const act = await ownerTx(t, (tx) => tx.leadActivity.findFirst({ where: { leadId: id, type: 'DOCUMENT_UPLOADED' } }));
      expect(act?.data).toMatchObject({ documentId: r.body.data.id, category: 'PAN' });
      const audit = await ownerTx(t, (tx) => tx.auditLog.findFirst({ where: { action: 'document.uploaded', entityId: r.body.data.id } }));
      expect(audit?.after).toMatchObject({ sha256: r.body.data.sha256, sizeBytes: PDF.length });
      // Each allowed image type is recognized from its bytes.
      for (const [buf, type] of [
        [JPEG, 'image/jpeg'],
        [PNG, 'image/png'],
        [WEBP, 'image/webp'],
      ] as const) {
        const d = (await upload(id, buf, { category: 'PHOTO' }, exec.token, 'photo.pdf').expect(201)).body.data;
        expect(d.contentType).toBe(type);
        expect(d.fileName.endsWith(type === 'image/jpeg' ? '.jpg' : `.${type.split('/')[1]}`)).toBe(true);
      }
    });

    it('refuses missing, unknown and oversized files, bad categories and links to other leads', async () => {
      const id = await lead();
      expect((await upload(id, null).expect(422)).body.code).toBe('FILE_REQUIRED');
      expect(
        (await upload(id, Buffer.from('MZ\x90\x00 not a pdf'), { category: 'PAN' }, exec.token, 'evil.pdf').expect(422)).body.code,
      ).toBe('FILE_TYPE_NOT_ALLOWED');
      expect(
        (await upload(id, Buffer.from('<html><script>alert(1)</script>'), { category: 'PAN' }, exec.token, 'x.pdf').expect(422)).body.code,
      ).toBe('FILE_TYPE_NOT_ALLOWED');
      // Over the 2 MB test limit: refused by the service, or by the upload cap above it.
      const big = Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024 + 10)]);
      const tooBig = await upload(id, big);
      expect([413, 422]).toContain(tooBig.status);
      await upload(id, PDF, { category: 'PASSPORT' }).expect(400);
      await upload(id, PDF, { category: 'PAN', bookingId: 'nope' }).expect(400);
      await upload(id, PDF, { category: 'PAN', secret: 'x' }).expect(400);
      const otherLead = await lead();
      const rows = await ownerTx(t, (tx) => tx.document.count({ where: { leadId: id } }));
      expect(rows).toBe(0);
      // A booking id that is not this lead's.
      expect((await upload(id, PDF, { category: 'BOOKING_FORM', bookingId: otherLead }).expect(422)).body.code).toBe('UNKNOWN_BOOKING');
      expect((await upload(id, PDF, { category: 'BOOKING_FORM', onboardingStepId: otherLead }).expect(422)).body.code).toBe('UNKNOWN_STEP');
    });

    it('attaches a file to an onboarding step, which shows it', async () => {
      const inv = await inventory(t, org.token, checker.token);
      const [unit] = await inv.units(1);
      const id = await lead();
      const b = (
        await t
          .http()
          .post(`${api}/leads/${id}/bookings`)
          .auth(exec.token, bearer)
          .send({ unitId: unit, agreedPriceMinor: PRICE })
          .expect(201)
      ).body.data;
      await t.http().post(`${api}/bookings/${b.id}/approve`).auth(checker.token, bearer).expect(200);
      const c = (await t.http().get(`${api}/bookings/${b.id}/onboarding`).auth(exec.token, bearer).expect(200)).body.data;
      const kyc = c.steps.find((s: { name: string }) => s.name === 'Collect KYC documents');
      const d = (await upload(id, PDF, { category: 'ID_PROOF', onboardingStepId: kyc.id }).expect(201)).body.data;
      expect(d).toMatchObject({ booking: { id: b.id, number: b.number }, onboardingStep: { id: kyc.id, name: 'Collect KYC documents' } });
      const after = (await t.http().get(`${api}/onboarding/${c.id}`).auth(exec.token, bearer).expect(200)).body.data;
      expect(after.steps.find((s: { id: string }) => s.id === kyc.id).documents).toEqual([
        { id: d.id, fileName: 'pan card.pdf', status: 'UPLOADED', category: 'ID_PROOF' },
      ]);
    });

    it('refuses uploads to a merged lead', async () => {
      const keep = await lead();
      const gone = await lead();
      await t.http().post(`${api}/leads/${keep}/merge`).auth(org.token, bearer).send({ otherLeadId: gone }).expect(200);
      expect((await upload(gone, PDF).expect(422)).body.code).toBe('LEAD_MERGED');
    });
  });

  describe('downloading', () => {
    it('sends the exact bytes as an attachment that is never cached, and audits every download', async () => {
      const id = await lead();
      const d = (await upload(id, PNG, { category: 'PHOTO' }, exec.token, 'Ramesh photo.png').expect(201)).body.data;
      const r = await t
        .http()
        .get(`${api}/documents/${d.id}/content`)
        .auth(exec.token, bearer)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect((r.body as Buffer).equals(PNG)).toBe(true);
      expect(r.headers['content-type']).toBe('image/png');
      expect(r.headers['content-disposition']).toContain('attachment; filename="Ramesh photo.png"');
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      const audits = await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'document.downloaded', entityId: d.id } }));
      expect(audits).toBe(1);
    });
  });

  describe('review', () => {
    it('someone other than the uploader verifies or rejects (with a reason); the database refuses self-review', async () => {
      const id = await lead();
      const a = (await upload(id, PDF).expect(201)).body.data;
      const b = (await upload(id, JPEG, { category: 'ADDRESS_PROOF' }).expect(201)).body.data;
      // A salesperson cannot review; the uploader cannot review their own.
      await act(a.id, 'verify', exec.token).expect(403);
      // The reviewer role has no upload permission.
      await upload(id, PDF, { category: 'PAN' }, checker.token).expect(403);
      await t.http().post(`${api}/documents/${a.id}/verify`).auth(checker.token, bearer).set('If-Match', '9').expect(412);
      const v = (await act(a.id, 'verify', checker.token).expect(200)).body.data;
      expect(v).toMatchObject({ status: 'VERIFIED', reviewedBy: { id: checker.membershipId } });
      expect((await act(a.id, 'reject', checker.token, { reason: 'Blurred' }).expect(422)).body.code).toBe('DOCUMENT_ALREADY_REVIEWED');
      await act(b.id, 'reject', checker.token, {}).expect(400);
      const r = (await act(b.id, 'reject', checker.token, { reason: 'Address not readable' }).expect(200)).body.data;
      expect(r).toMatchObject({ status: 'REJECTED', rejectionReason: 'Address not readable' });
      const types = (
        await ownerTx(t, (tx) =>
          tx.leadActivity.findMany({ where: { leadId: id, type: { in: ['DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED'] } } }),
        )
      ).map((x) => x.type);
      expect(types.sort()).toEqual(['DOCUMENT_REJECTED', 'DOCUMENT_VERIFIED']);
      const c = (await upload(id, PDF).expect(201)).body.data;
      await expect(
        ownerTx(t, (tx) =>
          tx.document.update({
            where: { id: c.id },
            data: { status: 'VERIFIED', reviewedById: exec.membershipId, reviewedAt: new Date() },
          }),
        ),
      ).rejects.toThrow(/documents_reviewer_not_uploader/);
    });

    it('archives with a reason: hidden from the list, still downloadable by reviewers only', async () => {
      const id = await lead();
      const d = (await upload(id, PDF).expect(201)).body.data;
      await act(d.id, 'archive', exec.token, { reason: 'Uploaded by mistake' }).expect(403);
      await act(d.id, 'archive', checker.token, {}).expect(400);
      const a = (await act(d.id, 'archive', checker.token, { reason: 'Wrong customer' }).expect(200)).body.data;
      expect(a).toMatchObject({ status: 'ARCHIVED', archiveReason: 'Wrong customer' });
      expect((await act(d.id, 'archive', checker.token, { reason: 'Again' }).expect(422)).body.code).toBe('DOCUMENT_ARCHIVED');
      const list = (await t.http().get(`${api}/leads/${id}/documents`).auth(exec.token, bearer).expect(200)).body.data;
      expect(list.map((x: { id: string }) => x.id)).not.toContain(d.id);
      const all = (await t.http().get(`${api}/leads/${id}/documents`).query({ archived: 'yes' }).auth(exec.token, bearer).expect(200)).body
        .data;
      expect(all.map((x: { id: string }) => x.id)).toContain(d.id);
      await t.http().get(`${api}/documents/${d.id}/content`).auth(exec.token, bearer).expect(404);
      await t.http().get(`${api}/documents/${d.id}/content`).auth(checker.token, bearer).expect(200);
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'document.archived', entityId: d.id } }))).toBe(1);
    });
  });

  describe('storage status, scope and isolation', () => {
    it('reports the storage in use', async () => {
      const s = (await t.http().get(`${api}/documents/storage`).auth(exec.token, bearer).expect(200)).body.data;
      expect(s).toEqual({ provider: 'local', connected: true, maxMegabytes: 2, virusScan: { provider: 'none', connected: false } });
    });

    it('labels files as not scanned when no virus scanner is connected', async () => {
      const id = await lead();
      const doc = (await upload(id, PDF).expect(201)).body.data;
      expect(doc.virusScan).toEqual({ status: 'NOT_SCANNED', scannedAt: null, engine: null });
    });

    it("keeps to the lead's data scope; read-only roles cannot upload", async () => {
      const id = await lead();
      const d = (await upload(id, PDF).expect(201)).body.data;
      await t.http().get(`${api}/leads/${id}/documents`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/documents/${d.id}`).auth(exec2.token, bearer).expect(404);
      await t.http().get(`${api}/documents/${d.id}/content`).auth(exec2.token, bearer).expect(404);
      await upload(id, PDF, { category: 'PAN' }, exec2.token).expect(404);
      await t.http().get(`${api}/documents/${d.id}`).auth(checker.token, bearer).expect(200);
      await upload(id, PDF, { category: 'PAN' }, finance.token).expect(403);
      // Nothing about another salesperson's files leaks through a failed request.
      expect(await ownerTx(t, (tx) => tx.auditLog.count({ where: { action: 'document.downloaded', entityId: d.id } }))).toBe(0);
    });

    it("never shows, sends or changes another organization's documents", async () => {
      const id = await lead();
      const d = (await upload(id, PDF).expect(201)).body.data;
      await t.http().get(`${api}/documents/${d.id}`).auth(other.token, bearer).expect(404);
      await t.http().get(`${api}/documents/${d.id}/content`).auth(other.token, bearer).expect(404);
      await t.http().get(`${api}/leads/${id}/documents`).auth(other.token, bearer).expect(404);
      await upload(id, PDF, { category: 'PAN' }, other.token).expect(404);
      for (const p of ['verify', 'archive']) await act(d.id, p, other.token, { reason: 'Not mine' }).expect(404);
      const row = await ownerTx(t, (tx) => tx.document.findUniqueOrThrow({ where: { id: d.id } }));
      expect(row.status).toBe('UPLOADED');
    });
  });
});

describe('Document authorization matrix', () => {
  let t: TestApp;
  let leadId: string;
  let documentId: string;
  const tokens = new Map<string, string>();
  type Call = { name: string; perm: PermissionKey; run: (token: string) => Promise<number> };
  const status = async (p: PromiseLike<{ status: number }>) => (await p).status;
  const cases_: Call[] = [
    {
      name: 'GET /documents/storage',
      perm: 'document:read',
      run: (tk) => status(t.http().get(`${api}/documents/storage`).auth(tk, bearer)),
    },
    {
      name: 'GET /leads/:id/documents',
      perm: 'document:read',
      run: (tk) => status(t.http().get(`${api}/leads/${leadId}/documents`).auth(tk, bearer)),
    },
    {
      name: 'POST /leads/:id/documents',
      perm: 'document:upload',
      run: (tk) => status(t.http().post(`${api}/leads/${leadId}/documents`).auth(tk, bearer).field('category', 'NOPE')),
    },
    {
      name: 'GET /documents/:id',
      perm: 'document:read',
      run: (tk) => status(t.http().get(`${api}/documents/${documentId}`).auth(tk, bearer)),
    },
    {
      name: 'GET /documents/:id/content',
      perm: 'document:read',
      run: (tk) => status(t.http().get(`${api}/documents/${documentId}/content`).auth(tk, bearer)),
    },
    {
      name: 'POST /documents/:id/verify',
      perm: 'document:verify',
      run: (tk) => status(t.http().post(`${api}/documents/${documentId}/verify`).auth(tk, bearer).set('If-Match', 'x')),
    },
    ...(['reject', 'archive'] as const).map((p): Call => ({
      name: `POST /documents/:id/${p}`,
      perm: 'document:verify',
      run: (tk) => status(t.http().post(`${api}/documents/${documentId}/${p}`).auth(tk, bearer).send({})),
    })),
  ];
  beforeAll(async () => {
    t = await createTestApp();
    await resetRateLimits();
    const owner = await newOrg(t, 'doc-matrix');
    tokens.set('org_owner', owner.token);
    for (const role of SYSTEM_ROLES.filter((r) => r.key !== 'org_owner')) {
      tokens.set(role.key, (await addMember(t, owner.token, 'doc-matrix', [role.key], `${role.key}@doc-matrix.test`)).token);
    }
    leadId = (
      await t
        .http()
        .post(`${api}/leads`)
        .auth(owner.token, bearer)
        .send({ source: 'WALK_IN', contact: { fullName: 'Matrix Buyer', phone: '+919820066666' } })
        .expect(201)
    ).body.data.id;
    documentId = (
      await t
        .http()
        .post(`${api}/leads/${leadId}/documents`)
        .auth(owner.token, bearer)
        .field('category', 'PAN')
        .attach('file', PDF, 'pan.pdf')
        .expect(201)
    ).body.data.id;
  });
  afterAll(() => t.close());

  const cases = SYSTEM_ROLES.flatMap((role) => cases_.map((c) => [role.key, c.name, role.permissions.includes(c.perm)] as const));
  it.each(cases)('%s → %s allowed=%s', async (roleKey, name, allowed) => {
    const code = await cases_.find((c) => c.name === name)!.run(tokens.get(roleKey)!);
    if (allowed) expect(code).not.toBe(403);
    else expect(code).toBe(403);
  });
});
