import { createReadStream } from 'node:fs';
import { link, mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Storage failed or is not connected. Never contains credentials. */
export class StorageError extends Error {}

/**
 * The file storage port (ADR 0005, 0021). Keys are made by the app, never by users. Adapters:
 * none (not connected), local (a folder on the server, free) and s3 (any S3-compatible store:
 * MinIO self-hosted and free, AWS S3, Cloudflare R2).
 */
export interface Storage {
  readonly provider: 'none' | 'local' | 's3';
  readonly configured: boolean;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Readable>;
  /** Whether the store answers, for the status shown to admins. */
  check(): Promise<boolean>;
}

class NoStorage implements Storage {
  readonly provider = 'none' as const;
  readonly configured = false;
  put(): Promise<void> {
    return Promise.reject(new StorageError('File storage is not connected'));
  }
  get(): Promise<Readable> {
    return Promise.reject(new StorageError('File storage is not connected'));
  }
  check() {
    return Promise.resolve(false);
  }
}

/** Files in a folder on the API server. Fine for one server; use s3 when there is more than one. */
class LocalStorage implements Storage {
  readonly provider = 'local' as const;
  readonly configured = true;
  private readonly root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  private path(key: string) {
    const p = resolve(this.root, ...key.split('/'));
    if (!p.startsWith(this.root + sep)) throw new StorageError('Invalid storage key');
    return p;
  }
  async put(key: string, body: Buffer) {
    const p = this.path(key);
    // Write to a temporary name, then link it into place: a half-written file is never served,
    // and an existing file is never replaced.
    const tmp = `${p}.${process.pid}.part`;
    try {
      await mkdir(dirname(p), { recursive: true, mode: 0o700 });
      await writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
      await link(tmp, p);
    } catch (e) {
      throw new StorageError((e as { code?: string } | null)?.code === 'EEXIST' ? 'The file already exists' : 'Could not save the file');
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }
  async get(key: string) {
    const p = this.path(key);
    try {
      await stat(p);
    } catch {
      throw new StorageError('The file is missing from storage');
    }
    return createReadStream(p);
  }
  async check() {
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      return true;
    } catch {
      return false;
    }
  }
}

class S3Storage implements Storage {
  readonly provider = 's3' as const;
  readonly configured = true;
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}
  async put(key: string, body: Buffer, contentType: string) {
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
    } catch {
      throw new StorageError('Could not save the file to storage');
    }
  }
  async get(key: string) {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!r.Body) throw new Error('empty');
      return r.Body as Readable;
    } catch {
      throw new StorageError('Could not read the file from storage');
    }
  }
  async check() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}

@Injectable()
export class StorageFactory {
  readonly storage: Storage;
  constructor(config: ConfigService) {
    const provider = config.get<string>('STORAGE_PROVIDER') ?? 'none';
    if (provider === 'local') {
      this.storage = new LocalStorage(config.get<string>('STORAGE_LOCAL_DIR') ?? join(process.cwd(), 'data', 'documents'));
    } else if (provider === 's3') {
      const endpoint = config.get<string>('S3_ENDPOINT');
      this.storage = new S3Storage(
        new S3Client({
          region: config.get<string>('S3_REGION') ?? 'us-east-1',
          ...(endpoint ? { endpoint } : {}),
          forcePathStyle: String(config.get('S3_FORCE_PATH_STYLE') ?? 'true') === 'true',
          credentials: {
            accessKeyId: config.get<string>('S3_ACCESS_KEY_ID')!,
            secretAccessKey: config.get<string>('S3_SECRET_ACCESS_KEY')!,
          },
        }),
        config.get<string>('S3_BUCKET')!,
      );
    } else {
      this.storage = new NoStorage();
    }
  }
}
