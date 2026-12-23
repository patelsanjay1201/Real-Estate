import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ActorType } from '@reos/db';
import { businessRule } from '../../common/errors';
import { MalwareScannerFactory, ScannerError } from '../../infrastructure/malware/malware-scanner';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { StorageError, StorageFactory } from '../../infrastructure/storage/storage';
import { type AuditActor, AuditService } from '../audit/audit.service';
import { safeFileName, sniffType } from '../documents/file-type';
import { MAX_FILES } from './ticket-rules';

export interface IncomingFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/** A file checked, scanned and stored, ready to be recorded with its message. */
export interface StoredFile {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageProvider: string;
  storageKey: string;
  scanStatus: 'CLEAN' | 'NOT_SCANNED';
  scanEngine: string | null;
}

export interface Uploader {
  actor: AuditActor & { organizationId: string; userId: string };
  actorType: ActorType;
  /** What the files are for, for the audit entry of a blocked one. */
  entityType: string;
  entityId: string;
}

const unavailable = (code: string, message: string, status = HttpStatus.SERVICE_UNAVAILABLE) =>
  new HttpException({ code, message }, status);

/** Files on ticket messages: the same storage, limits, type check and virus scan as customer documents (ADR 0021, 0029). */
@Injectable()
export class TicketFilesService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly storages: StorageFactory,
    private readonly scanners: MalwareScannerFactory,
    private readonly config: ConfigService,
  ) {}

  private get maxBytes() {
    return Number(this.config.get('DOCUMENT_MAX_MB') ?? 15) * 1024 * 1024;
  }

  options() {
    return { enabled: this.storages.storage.configured, maxMegabytes: this.maxBytes / 1024 / 1024, maxFiles: MAX_FILES };
  }

  /**
   * Checks every file before storing any. They are stored before the message is written, so no row stays
   * locked during an upload; if the message is then refused, the bytes are left with nothing pointing to them.
   */
  async store(files: IncomingFile[] | undefined, by: Uploader): Promise<StoredFile[]> {
    if (!files?.length) return [];
    const storage = this.storages.storage;
    if (!storage.configured) throw unavailable('STORAGE_NOT_CONNECTED', 'Files cannot be added right now: file storage is not connected');
    if (files.length > MAX_FILES) throw businessRule('TOO_MANY_FILES', `Add at most ${MAX_FILES} files to one message`);
    const checked: { file: IncomingFile; row: StoredFile }[] = [];
    for (const file of files) {
      if (!file.size) throw businessRule('FILE_REQUIRED', 'One of the files is empty');
      if (file.size > this.maxBytes) throw businessRule('FILE_TOO_LARGE', `Files can be at most ${this.maxBytes / 1024 / 1024} MB`);
      const contentType = sniffType(file.buffer);
      if (!contentType) throw businessRule('FILE_TYPE_NOT_ALLOWED', 'Add a PDF, JPEG, PNG or WebP file');
      const fileName = safeFileName(file.originalname, contentType);
      const sha256 = createHash('sha256').update(file.buffer).digest('hex');
      const engine = await this.scan(file, fileName, sha256, by);
      checked.push({
        file,
        row: {
          fileName,
          contentType,
          sizeBytes: file.size,
          sha256,
          storageProvider: storage.provider,
          storageKey: `${by.actor.organizationId}/tickets/${randomUUID()}`,
          scanStatus: engine ? 'CLEAN' : 'NOT_SCANNED',
          scanEngine: engine,
        },
      });
    }
    try {
      for (const { file, row } of checked) await storage.put(row.storageKey, file.buffer, row.contentType);
    } catch (e) {
      throw unavailable('STORAGE_FAILED', e instanceof StorageError ? e.message : 'Could not save the file', HttpStatus.BAD_GATEWAY);
    }
    return checked.map((c) => c.row);
  }

  async open(a: { storageProvider: string; storageKey: string }): Promise<Readable> {
    const storage = this.storages.storage;
    if (!storage.configured || storage.provider !== a.storageProvider)
      throw unavailable('STORAGE_UNAVAILABLE', 'This file cannot be downloaded right now');
    try {
      return await storage.get(a.storageKey);
    } catch (e) {
      throw unavailable('STORAGE_FAILED', e instanceof StorageError ? e.message : 'Could not read the file', HttpStatus.BAD_GATEWAY);
    }
  }

  /** The scanner's name when clean, null when none is connected. An infected file, or no verdict, refuses the message. */
  private async scan(file: IncomingFile, fileName: string, sha256: string, by: Uploader): Promise<string | null> {
    const scanner = this.scanners.scanner;
    if (!scanner.configured) return null;
    let result;
    try {
      result = await scanner.scan(file.buffer);
    } catch (e) {
      const why = e instanceof ScannerError ? ` ${e.message}` : '';
      throw unavailable(
        'VIRUS_SCAN_UNAVAILABLE',
        `The file could not be checked for viruses, so nothing was saved. Try again shortly.${why}`,
      );
    }
    if (result.verdict !== 'infected') return result.engine;
    const { signature, engine } = result;
    await this.db.tenant(by.actor, (tx) =>
      this.audit.record(
        tx,
        by.actor,
        {
          action: 'ticket.malware_blocked',
          entityType: by.entityType,
          entityId: by.entityId,
          after: { fileName, sizeBytes: file.size, sha256, signature, engine },
        },
        by.actorType,
      ),
    );
    throw businessRule('FILE_INFECTED', 'This file contains a virus or other malware, so nothing was saved.');
  }
}
