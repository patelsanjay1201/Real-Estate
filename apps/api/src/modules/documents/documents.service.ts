import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import { businessRule, forbidden, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { MalwareScannerFactory, ScannerError } from '../../infrastructure/malware/malware-scanner';
import { StorageError, StorageFactory } from '../../infrastructure/storage/storage';
import { AuditService } from '../audit/audit.service';
import { leadScopeWhere } from '../leads/lead-scope';
import * as D from './documents.dto';
import { safeFileName, sniffType } from './file-type';

export const DOCUMENT_INCLUDE = {
  uploadedBy: { select: { id: true, user: { select: { fullName: true } } } },
  reviewedBy: { select: { id: true, user: { select: { fullName: true } } } },
  booking: { select: { id: true, number: true } },
  onboardingStep: { select: { id: true, name: true } },
} satisfies Prisma.DocumentInclude;
export type DocumentRow = Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>;

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

const notConnected = () =>
  new HttpException(
    { code: 'STORAGE_NOT_CONNECTED', message: 'File storage is not connected. Set STORAGE_PROVIDER.' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );

@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly storages: StorageFactory,
    private readonly config: ConfigService,
    private readonly scanners: MalwareScannerFactory,
  ) {}

  get maxBytes() {
    return Number(this.config.get('DOCUMENT_MAX_MB') ?? 15) * 1024 * 1024;
  }

  async status() {
    const s = this.storages.storage;
    const scanner = this.scanners.scanner;
    return {
      provider: s.provider,
      connected: s.configured && (await s.check()),
      maxMegabytes: this.maxBytes / 1024 / 1024,
      virusScan: { provider: scanner.provider, connected: scanner.configured && (await scanner.check()) },
    };
  }

  forLead(ctx: TenantContext, leadId: string, q: D.DocumentQuery) {
    return this.db.tenant(ctx, async (tx) => {
      await this.visibleLead(tx, ctx, leadId);
      return tx.document.findMany({
        where: { organizationId: ctx.organizationId, leadId, ...(q.archived ? {} : { status: { not: 'ARCHIVED' } }) },
        include: DOCUMENT_INCLUDE,
        orderBy: { id: 'desc' },
        take: 500,
      });
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  /**
   * Stores the file and its record together: the bytes are written inside the transaction, so a
   * failed write leaves no record, and a refused record leaves no reachable file.
   */
  async upload(ctx: TenantContext, leadId: string, file: UploadedFile | undefined, dto: D.UploadDocumentDto): Promise<DocumentRow> {
    const storage = this.storages.storage;
    if (!storage.configured) throw notConnected();
    if (!file || !file.size) throw businessRule('FILE_REQUIRED', 'Choose a file to upload');
    if (file.size > this.maxBytes) throw businessRule('FILE_TOO_LARGE', `Files can be at most ${this.maxBytes / 1024 / 1024} MB`);
    const type = sniffType(file.buffer);
    if (!type) throw businessRule('FILE_TYPE_NOT_ALLOWED', 'Upload a PDF, JPEG, PNG or WebP file');
    const fileName = safeFileName(file.originalname, type);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const scan = await this.scan(ctx, leadId, file, fileName, sha256);

    return this.db.tenant(ctx, async (tx) => {
      const lead = await this.visibleLead(tx, ctx, leadId);
      if (lead.mergedIntoId) throw businessRule('LEAD_MERGED', 'This lead was merged; upload to the lead it was merged into');
      if (dto.bookingId) {
        const b = await tx.booking.findFirst({ where: { id: dto.bookingId, organizationId: ctx.organizationId, leadId } });
        if (!b) throw businessRule('UNKNOWN_BOOKING', "The booking is not one of this lead's bookings");
      }
      if (dto.onboardingStepId) {
        const s = await tx.onboardingStep.findFirst({
          where: { id: dto.onboardingStepId, organizationId: ctx.organizationId, checklist: { leadId } },
          include: { checklist: true },
        });
        if (!s) throw businessRule('UNKNOWN_STEP', "The step is not part of this lead's onboarding");
        if (dto.bookingId && s.checklist.bookingId !== dto.bookingId)
          throw businessRule('UNKNOWN_STEP', 'The step belongs to another booking');
        dto.bookingId = s.checklist.bookingId;
      }
      const storageKey = `${ctx.organizationId}/${leadId}/${randomUUID()}`;
      const doc = await tx.document.create({
        data: {
          organizationId: ctx.organizationId,
          leadId,
          bookingId: dto.bookingId ?? null,
          onboardingStepId: dto.onboardingStepId ?? null,
          category: dto.category,
          fileName,
          contentType: type,
          sizeBytes: file.size,
          sha256,
          storageProvider: storage.provider,
          storageKey,
          note: dto.note || null,
          uploadedById: ctx.membershipId,
          scanStatus: scan ? 'CLEAN' : 'NOT_SCANNED',
          scannedAt: scan ? new Date() : null,
          scanEngine: scan?.engine ?? null,
        },
        include: DOCUMENT_INCLUDE,
      });
      try {
        await storage.put(storageKey, file.buffer, type);
      } catch (e) {
        throw new HttpException(
          { code: 'STORAGE_FAILED', message: e instanceof StorageError ? e.message : 'Could not save the file' },
          HttpStatus.BAD_GATEWAY,
        );
      }
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId,
          type: 'DOCUMENT_UPLOADED',
          actorId: ctx.membershipId,
          body: dto.note || null,
          data: { documentId: doc.id, fileName, category: dto.category, step: doc.onboardingStep?.name ?? null },
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'document.uploaded',
        entityType: 'document',
        entityId: doc.id,
        after: {
          leadId,
          category: dto.category,
          fileName,
          contentType: type,
          sizeBytes: file.size,
          sha256,
          scanStatus: doc.scanStatus,
          bookingId: doc.bookingId,
          onboardingStepId: doc.onboardingStepId,
        },
      });
      return doc;
    });
  }

  /**
   * Scans the bytes before anything is stored (design section 11). Infected: refused, never stored, and
   * the attempt is audited. A connected scanner that gives no verdict also refuses the upload (fail closed).
   * No scanner connected: returns null, and the document is stored as NOT_SCANNED.
   */
  private async scan(ctx: TenantContext, leadId: string, file: UploadedFile, fileName: string, sha256: string) {
    const scanner = this.scanners.scanner;
    if (!scanner.configured) return null;
    let result;
    try {
      result = await scanner.scan(file.buffer);
    } catch (e) {
      throw new HttpException(
        {
          code: 'VIRUS_SCAN_UNAVAILABLE',
          message:
            `The file could not be checked for viruses, so it was not saved. Try again shortly. ${e instanceof ScannerError ? e.message : ''}`.trim(),
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (result.verdict === 'infected') {
      await this.db.tenant(ctx, async (tx) => {
        await this.visibleLead(tx, ctx, leadId);
        await this.audit.record(tx, ctx, {
          action: 'document.malware_blocked',
          entityType: 'lead',
          entityId: leadId,
          after: { fileName, sizeBytes: file.size, sha256, signature: result.signature, engine: result.engine },
        });
      });
      throw businessRule('FILE_INFECTED', 'This file contains a virus or other malware, so it was not saved.');
    }
    return result;
  }

  /** The file's bytes. Every download is audited; archived files only reach reviewers. */
  async content(ctx: TenantContext, id: string): Promise<{ doc: DocumentRow; stream: Readable }> {
    const doc = await this.db.tenant(ctx, async (tx) => {
      const d = await this.visible(tx, ctx, id);
      if (d.status === 'ARCHIVED' && !ctx.permissions.has('document:verify')) throw notFound('Document');
      await this.audit.record(tx, ctx, {
        action: 'document.downloaded',
        entityType: 'document',
        entityId: id,
        after: { fileName: d.fileName },
      });
      return d;
    });
    const storage = this.storages.storage;
    if (!storage.configured) throw notConnected();
    if (storage.provider !== doc.storageProvider) {
      throw new HttpException(
        { code: 'STORAGE_MISMATCH', message: `This file was saved in ${doc.storageProvider} storage, which is not connected` },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      return { doc, stream: await storage.get(doc.storageKey) };
    } catch (e) {
      throw new HttpException(
        { code: 'STORAGE_FAILED', message: e instanceof StorageError ? e.message : 'Could not read the file' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /** Someone other than the uploader confirms the document is genuine and readable, or rejects it with a reason. */
  review(ctx: TenantContext, id: string, decision: 'VERIFIED' | 'REJECTED', reason: string | undefined, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id, expectedVersion);
      if (before.status !== 'UPLOADED')
        throw businessRule('DOCUMENT_ALREADY_REVIEWED', `The document is already ${before.status.toLowerCase()}`);
      if (before.uploadedById === ctx.membershipId) throw forbidden('Someone other than the uploader must review a document');
      const after = await tx.document.update({
        where: { id },
        data: {
          status: decision,
          reviewedById: ctx.membershipId,
          reviewedAt: new Date(),
          rejectionReason: decision === 'REJECTED' ? reason! : null,
          version: { increment: 1 },
        },
        include: DOCUMENT_INCLUDE,
      });
      await tx.leadActivity.create({
        data: {
          organizationId: ctx.organizationId,
          leadId: before.leadId,
          type: decision === 'VERIFIED' ? 'DOCUMENT_VERIFIED' : 'DOCUMENT_REJECTED',
          actorId: ctx.membershipId,
          body: reason ?? null,
          data: { documentId: id, fileName: before.fileName, category: before.category },
        },
      });
      await this.audit.record(tx, ctx, {
        action: decision === 'VERIFIED' ? 'document.verified' : 'document.rejected',
        entityType: 'document',
        entityId: id,
        before: { status: before.status },
        after: { status: decision, ...(reason ? { reason } : {}) },
      });
      return after;
    });
  }

  /** Hidden from the lead's list; the record and the file stay, for the audit trail. */
  archive(ctx: TenantContext, id: string, reason: string, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      const before = await this.lock(tx, ctx, id, expectedVersion);
      if (before.status === 'ARCHIVED') throw businessRule('DOCUMENT_ARCHIVED', 'The document is already archived');
      const after = await tx.document.update({
        where: { id },
        data: { status: 'ARCHIVED', archivedAt: new Date(), archiveReason: reason, version: { increment: 1 } },
        include: DOCUMENT_INCLUDE,
      });
      await this.audit.record(tx, ctx, {
        action: 'document.archived',
        entityType: 'document',
        entityId: id,
        before: { status: before.status },
        after: { status: 'ARCHIVED', reason },
      });
      return after;
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async visibleLead(tx: Tx, ctx: TenantContext, leadId: string) {
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
    });
    if (!lead) throw notFound('Lead');
    return lead;
  }

  private async visible(tx: Tx, ctx: TenantContext, id: string): Promise<DocumentRow> {
    const doc = await tx.document.findFirst({ where: { id, organizationId: ctx.organizationId }, include: DOCUMENT_INCLUDE });
    if (!doc) throw notFound('Document');
    // Visible when its lead is.
    const lead = await tx.lead.findFirst({
      where: { AND: [{ id: doc.leadId, organizationId: ctx.organizationId }, await leadScopeWhere(tx, ctx)] },
      select: { id: true },
    });
    if (!lead) throw notFound('Document');
    return doc;
  }

  private async lock(tx: Tx, ctx: TenantContext, id: string, expectedVersion?: number) {
    await this.visible(tx, ctx, id);
    await tx.$queryRaw`SELECT id FROM documents WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const d = await tx.document.findUniqueOrThrow({ where: { id } });
    if (expectedVersion !== undefined && d.version !== expectedVersion) throw staleVersion();
    return d;
  }
}
