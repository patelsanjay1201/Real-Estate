import type { Readable } from 'node:stream';
import type { Response } from 'express';

/** Sends a stored file: always as an attachment, never cached, and never run by the browser. */
export function sendFile(res: Response, file: { fileName: string; contentType: string; sizeBytes: number }, stream: Readable) {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Length', String(file.sizeBytes));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
