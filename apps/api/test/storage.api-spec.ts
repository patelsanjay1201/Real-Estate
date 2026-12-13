import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { StorageError, StorageFactory } from '../src/infrastructure/storage/storage';

/**
 * The storage adapters against real stores: a temporary folder, and an S3-compatible server
 * (MinIO in CI; set S3_TEST_ENDPOINT, S3_TEST_ACCESS_KEY_ID and S3_TEST_SECRET_ACCESS_KEY locally).
 */
const config = (values: Record<string, string | undefined>) => ({ get: (k: string) => values[k] }) as unknown as ConfigService;
const read = async (s: Readable) => {
  const chunks: Buffer[] = [];
  for await (const c of s) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
};

describe('Storage adapters', () => {
  it('none: says it is not connected and stores nothing', async () => {
    const s = new StorageFactory(config({ STORAGE_PROVIDER: 'none' })).storage;
    expect(s).toMatchObject({ provider: 'none', configured: false });
    await expect(s.put('a/b', Buffer.from('x'), 'application/pdf')).rejects.toThrow('File storage is not connected');
    expect(await s.check()).toBe(false);
  });

  it('local: writes and reads back exact bytes, never overwrites, and refuses keys that leave its folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reos-storage-'));
    const s = new StorageFactory(config({ STORAGE_PROVIDER: 'local', STORAGE_LOCAL_DIR: dir })).storage;
    expect(await s.check()).toBe(true);
    const body = Buffer.from('%PDF-1.7 local test');
    await s.put('org/lead/one', body, 'application/pdf');
    expect((await read(await s.get('org/lead/one'))).equals(body)).toBe(true);
    await expect(s.put('org/lead/one', Buffer.from('other'), 'application/pdf')).rejects.toThrow('The file already exists');
    expect((await read(await s.get('org/lead/one'))).equals(body)).toBe(true);
    await expect(s.get('org/lead/missing')).rejects.toThrow('The file is missing from storage');
    await expect(s.put('../escape', body, 'application/pdf')).rejects.toBeInstanceOf(StorageError);
    await expect(s.get('org/../../etc/passwd')).rejects.toBeInstanceOf(StorageError);
  });

  it('s3: writes and reads back exact bytes in a private bucket, and reports a missing bucket as not connected', async () => {
    const endpoint = process.env.S3_TEST_ENDPOINT ?? 'http://127.0.0.1:9000';
    const accessKeyId = process.env.S3_TEST_ACCESS_KEY_ID ?? 'reos';
    const secretAccessKey = process.env.S3_TEST_SECRET_ACCESS_KEY ?? 'reos-minio-secret';
    const bucket = `reos-test-${Date.now()}`;
    await new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } }).send(
      new CreateBucketCommand({ Bucket: bucket }),
    );
    const values = {
      STORAGE_PROVIDER: 's3',
      S3_ENDPOINT: endpoint,
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: accessKeyId,
      S3_SECRET_ACCESS_KEY: secretAccessKey,
      S3_FORCE_PATH_STYLE: 'true',
    };
    const s = new StorageFactory(config(values)).storage;
    expect(s).toMatchObject({ provider: 's3', configured: true });
    expect(await s.check()).toBe(true);
    const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300_000, 9)]);
    await s.put('org/lead/photo', body, 'image/png');
    expect((await read(await s.get('org/lead/photo'))).equals(body)).toBe(true);
    await expect(s.get('org/lead/missing')).rejects.toThrow('Could not read the file from storage');
    const wrong = new StorageFactory(config({ ...values, S3_BUCKET: `${bucket}-missing` })).storage;
    expect(await wrong.check()).toBe(false);
  });
});
