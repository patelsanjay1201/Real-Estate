import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { MetaGraph } from '../../infrastructure/meta/meta-graph';
import type { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { SecretBox } from '../../infrastructure/secrets/secret-box';
import type { AuditService } from '../audit/audit.service';
import type { CaptureService } from '../intake/capture.service';
import type { TenantContext } from '../../common/tenant-context';
import { WhatsAppService } from './whatsapp.service';

/** With WHATSAPP_PROVIDER=none nothing is received or sent, and nothing touches the database. */
describe('WhatsAppService when WhatsApp is not connected', () => {
  const config = new ConfigService({
    WHATSAPP_PROVIDER: 'none',
    META_VERIFY_TOKEN: 'verify-token-0123456789',
    META_APP_SECRET: 'app-secret-0123456789',
  });
  const untouched = new Proxy({}, { get: () => () => Promise.reject(new Error('must not be called')) });
  const svc = new WhatsAppService(
    untouched as PrismaService,
    untouched as AuditService,
    untouched as CaptureService,
    new MetaGraph(config),
    untouched as SecretBox,
    config,
    untouched as Redis,
  );

  it('says so', () => expect(svc.configured).toBe(false));

  it('refuses Meta’s verification even with the right token', () => {
    expect(() => svc.verifyChallenge('subscribe', 'verify-token-0123456789', '1')).toThrow('Verification failed');
  });

  it('answers webhooks with Not connected', async () => {
    await expect(svc.receiveWebhook(Buffer.from('{}'), 'sha256=00')).rejects.toMatchObject({ status: 404 });
  });

  it('refuses to send', async () => {
    await expect(svc.send({ organizationId: 'o' } as TenantContext, 'l', 'Hi')).rejects.toMatchObject({
      response: { code: 'WHATSAPP_NOT_CONNECTED' },
    });
  });
});
