import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import sharp from 'sharp';
import { businessRule, conflict, notFound, staleVersion } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import { MalwareScannerFactory, ScannerError } from '../../infrastructure/malware/malware-scanner';
import { PrismaService, Tx } from '../../infrastructure/prisma/prisma.service';
import { StorageError, StorageFactory } from '../../infrastructure/storage/storage';
import { AuditService } from '../audit/audit.service';
import { safeFileName, sniffType } from '../documents/file-type';
import { MediaLinkSigner } from './media-link';
import * as D from './social.dto';

export const MEDIA_INCLUDE = {
  project: { select: { id: true, name: true } },
  campaign: { select: { id: true, code: true, name: true } },
  uploadedBy: { select: { id: true, user: { select: { fullName: true } } } },
} satisfies Prisma.MediaAssetInclude;
export type MediaRow = Prisma.MediaAssetGetPayload<{ include: typeof MEDIA_INCLUDE }>;

export interface UploadedImage {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/** How long a signed link for Meta works. Meta fetches the image within seconds of the publish call. */
export const SIGNED_LINK_MINUTES = 60;
/** Images larger than this on their longest side are scaled down in the JPEG copy (Meta's largest size is 1440 wide). */
const MAX_SIDE = 2048;

const notConnected = () =>
  new HttpException(
    { code: 'STORAGE_NOT_CONNECTED', message: 'File storage is not connected. Set STORAGE_PROVIDER.' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );

/**
 * The media library (ADR 0035): images for posts, each scanned for malware before it is stored, with a
 * JPEG copy made by sharp (Instagram takes JPEG only), its size, and tags and usage rights. Meta fetches the
 * JPEG copy through a signed link that expires; nothing else is public.
 */
@Injectable()
export class MediaService {
  readonly links: MediaLinkSigner;

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly storages: StorageFactory,
    private readonly scanners: MalwareScannerFactory,
    private readonly config: ConfigService,
  ) {
    this.links = new MediaLinkSigner(config.get<string>('SECRETS_KEY'));
  }

  get maxBytes() {
    return Number(this.config.get('MEDIA_MAX_MB') ?? 20) * 1024 * 1024;
  }

  /** The address Meta fetches an image from, or null when PUBLIC_API_URL is not set. */
  signedUrl(organizationId: string, mediaId: string, now = new Date()): string | null {
    const base = this.config.get<string>('PUBLIC_API_URL');
    if (!base || !this.links.configured) return null;
    const token = this.links.sign(organizationId, mediaId, new Date(now.getTime() + SIGNED_LINK_MINUTES * 60_000));
    return `${base.replace(/\/+$/, '')}/api/v1/media/signed/${token}`;
  }

  list(ctx: TenantContext, q: D.MediaQuery) {
    return this.db.tenant(ctx, (tx) => {
      const where: Prisma.MediaAssetWhereInput = {
        organizationId: ctx.organizationId,
        ...(q.archived ? {} : { archived: false }),
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.campaignId ? { campaignId: q.campaignId } : {}),
        ...(q.category ? { category: { equals: q.category, mode: 'insensitive' } } : {}),
        ...(q.q
          ? { OR: [{ originalName: { contains: q.q, mode: 'insensitive' } }, { category: { contains: q.q, mode: 'insensitive' } }] }
          : {}),
      };
      return tx.mediaAsset.findMany({
        where,
        include: MEDIA_INCLUDE,
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      });
    });
  }

  get(ctx: TenantContext, id: string) {
    return this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
  }

  async upload(ctx: TenantContext, file: UploadedImage | undefined, dto: D.UploadMediaDto): Promise<MediaRow> {
    const storage = this.storages.storage;
    if (!storage.configured) throw notConnected();
    if (!file || !file.size) throw businessRule('FILE_REQUIRED', 'Choose an image to upload');
    if (file.size > this.maxBytes) throw businessRule('FILE_TOO_LARGE', `Images can be at most ${this.maxBytes / 1024 / 1024} MB`);
    const type = sniffType(file.buffer);
    if (!type || type === 'application/pdf') throw businessRule('FILE_TYPE_NOT_ALLOWED', 'Upload a JPEG, PNG or WebP image');
    const checksum = createHash('sha256').update(file.buffer).digest('hex');

    const dup = await this.db.tenant(ctx, (tx) =>
      tx.mediaAsset.findFirst({ where: { organizationId: ctx.organizationId, checksum }, select: { id: true, originalName: true } }),
    );
    if (dup) throw conflict('DUPLICATE_MEDIA', `This image is already in the library as "${dup.originalName}"`, { mediaId: dup.id });

    const scan = await this.scan(ctx, file, checksum);
    let jpeg: { data: Buffer; width: number; height: number };
    try {
      const img = sharp(file.buffer, { failOn: 'error', limitInputPixels: 100_000_000 }).rotate();
      const { data, info } = await img
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      jpeg = { data, width: info.width, height: info.height };
    } catch {
      throw businessRule('IMAGE_UNREADABLE', 'The image could not be read. Save it again as JPEG or PNG and upload that.');
    }

    return this.db.tenant(ctx, async (tx) => {
      await this.checkTags(tx, ctx, dto);
      const id = randomUUID();
      const base = `${ctx.organizationId}/media/${id}`;
      const media = await tx.mediaAsset
        .create({
          data: {
            organizationId: ctx.organizationId,
            storageProvider: storage.provider,
            storageKey: `${base}/original`,
            jpegKey: `${base}/copy.jpg`,
            jpegSizeBytes: jpeg.data.length,
            originalName: safeFileName(file.originalname, type).slice(0, 200),
            contentType: type,
            sizeBytes: file.size,
            width: jpeg.width,
            height: jpeg.height,
            checksum,
            scanStatus: scan ? 'CLEAN' : 'NOT_SCANNED',
            scanEngine: scan?.engine ?? null,
            scannedAt: scan ? new Date() : null,
            projectId: dto.projectId ?? null,
            campaignId: dto.campaignId ?? null,
            category: dto.category ?? null,
            rightsOwner: dto.rightsOwner ?? null,
            licence: dto.licence ?? null,
            consentNote: dto.consentNote ?? null,
            uploadedById: ctx.membershipId,
          },
          include: MEDIA_INCLUDE,
        })
        .catch((e: unknown) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
            throw conflict('DUPLICATE_MEDIA', 'This image is already in the library');
          throw e;
        });
      try {
        await storage.put(media.storageKey, file.buffer, type);
        await storage.put(media.jpegKey, jpeg.data, 'image/jpeg');
      } catch (e) {
        throw new HttpException(
          { code: 'STORAGE_FAILED', message: e instanceof StorageError ? e.message : 'Could not save the file' },
          HttpStatus.BAD_GATEWAY,
        );
      }
      await this.audit.record(tx, ctx, {
        action: 'media.uploaded',
        entityType: 'media',
        entityId: media.id,
        after: {
          originalName: media.originalName,
          contentType: type,
          sizeBytes: file.size,
          checksum,
          width: media.width,
          height: media.height,
          scanStatus: media.scanStatus,
          projectId: media.projectId,
          campaignId: media.campaignId,
          category: media.category,
          rightsOwner: media.rightsOwner,
          licence: media.licence,
        },
      });
      return media;
    });
  }

  update(ctx: TenantContext, id: string, dto: D.UpdateMediaDto, expectedVersion?: number) {
    return this.db.tenant(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM media_assets WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const before = await this.visible(tx, ctx, id);
      if (expectedVersion !== undefined && before.version !== expectedVersion) throw staleVersion();
      await this.checkTags(tx, ctx, dto);
      const after = await tx.mediaAsset.update({
        where: { id },
        data: {
          projectId: dto.projectId,
          campaignId: dto.campaignId,
          category: dto.category,
          rightsOwner: dto.rightsOwner,
          licence: dto.licence,
          consentNote: dto.consentNote,
          archived: dto.archived,
          version: { increment: 1 },
        },
        include: MEDIA_INCLUDE,
      });
      const keys = ['projectId', 'campaignId', 'category', 'rightsOwner', 'licence', 'consentNote', 'archived'] as const;
      await this.audit.record(tx, ctx, {
        action: 'media.updated',
        entityType: 'media',
        entityId: id,
        before: Object.fromEntries(keys.map((k) => [k, before[k]])),
        after: Object.fromEntries(keys.map((k) => [k, after[k]])),
      });
      return after;
    });
  }

  /** The file for people signed in to the app. */
  async content(ctx: TenantContext, id: string, variant: 'original' | 'jpeg') {
    const m = await this.db.tenant(ctx, (tx) => this.visible(tx, ctx, id));
    return { media: m, stream: await this.read(m, variant), contentType: variant === 'jpeg' ? 'image/jpeg' : m.contentType };
  }

  /** The JPEG copy for Meta, through a signed link. Any problem with the link is a plain 404. */
  async signedContent(token: string) {
    const ref = this.links.verify(token);
    if (!ref) throw notFound('Image');
    const m = await this.db.tenant({ organizationId: ref.organizationId, userId: '' }, (tx) =>
      tx.mediaAsset.findFirst({ where: { id: ref.mediaId, organizationId: ref.organizationId } }),
    );
    if (!m) throw notFound('Image');
    return { media: m, stream: await this.read(m, 'jpeg') };
  }

  private async read(m: { storageProvider: string; storageKey: string; jpegKey: string }, variant: 'original' | 'jpeg'): Promise<Readable> {
    const storage = this.storages.storage;
    if (!storage.configured) throw notConnected();
    if (storage.provider !== m.storageProvider) {
      throw new HttpException(
        { code: 'STORAGE_MISMATCH', message: `This image was saved in ${m.storageProvider} storage, which is not connected` },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      return await storage.get(variant === 'jpeg' ? m.jpegKey : m.storageKey);
    } catch (e) {
      throw new HttpException(
        { code: 'STORAGE_FAILED', message: e instanceof StorageError ? e.message : 'Could not read the file' },
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  async visible(tx: Tx, ctx: TenantContext, id: string): Promise<MediaRow> {
    const m = await tx.mediaAsset.findFirst({ where: { id, organizationId: ctx.organizationId }, include: MEDIA_INCLUDE });
    if (!m) throw notFound('Image');
    return m;
  }

  private async checkTags(tx: Tx, ctx: TenantContext, dto: { projectId?: string | null; campaignId?: string | null }) {
    if (dto.projectId && !(await tx.project.count({ where: { id: dto.projectId, organizationId: ctx.organizationId } })))
      throw businessRule('INVALID_PROJECT', 'The project was not found');
    if (dto.campaignId && !(await tx.campaign.count({ where: { id: dto.campaignId, organizationId: ctx.organizationId } })))
      throw businessRule('INVALID_CAMPAIGN', 'The campaign was not found');
  }

  /** As for customer documents: infected files are refused and the attempt audited; a scanner that gives no verdict refuses (fail closed). */
  private async scan(ctx: TenantContext, file: UploadedImage, checksum: string) {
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
            `The image could not be checked for viruses, so it was not saved. Try again shortly. ${e instanceof ScannerError ? e.message : ''}`.trim(),
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (result.verdict === 'infected') {
      await this.db.tenant(ctx, (tx) =>
        this.audit.record(tx, ctx, {
          action: 'media.malware_blocked',
          entityType: 'organization',
          entityId: ctx.organizationId,
          after: { sizeBytes: file.size, checksum, signature: result.signature, engine: result.engine },
        }),
      );
      throw businessRule('FILE_INFECTED', 'This file contains a virus or other malware, so it was not saved.');
    }
    return result;
  }
}
