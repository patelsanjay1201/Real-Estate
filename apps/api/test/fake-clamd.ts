import { createServer, type Server } from 'node:net';

/** The standard, harmless EICAR antivirus test string. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** A stand-in for clamd that speaks INSTREAM and PING, and flags EICAR. */
export function fakeClamd(
  opts: { reply?: string; silent?: boolean; port?: number } = {},
): Promise<{ server: Server; port: number; received: Buffer[] }> {
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      if (opts.silent) return;
      buf = Buffer.concat([buf, d]);
      if (buf.toString('latin1').startsWith('zPING\0')) return void socket.end('PONG\0');
      const head = 'zINSTREAM\0'.length;
      let off = head;
      const chunks: Buffer[] = [];
      while (buf.length >= off + 4) {
        const len = buf.readUInt32BE(off);
        if (len === 0) {
          const data = Buffer.concat(chunks);
          received.push(data);
          const reply =
            opts.reply ??
            (data.includes(Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) ? 'stream: Win.Test.EICAR_HDB-1 FOUND\0' : 'stream: OK\0');
          return void socket.end(reply);
        }
        if (buf.length < off + 4 + len) return;
        chunks.push(buf.subarray(off + 4, off + 4 + len));
        off += 4 + len;
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port, received })),
  );
}
