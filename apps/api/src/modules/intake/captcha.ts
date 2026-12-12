import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface CaptchaResult {
  ok: boolean;
  reason?: string;
}

/**
 * Bot check for public website forms. CAPTCHA_PROVIDER picks the adapter:
 * - none: no check (forms rely on the hidden honeypot field and rate limits). The lead sources page says so.
 * - turnstile: Cloudflare Turnstile, which is free. Needs TURNSTILE_SECRET_KEY.
 */
export abstract class CaptchaVerifier {
  abstract readonly provider: string;
  /** False when no real check runs, so the UI never claims protection that is not there. */
  abstract readonly enabled: boolean;
  abstract verify(token: string | undefined, ip: string | undefined): Promise<CaptchaResult>;
}

export class NoCaptcha extends CaptchaVerifier {
  readonly provider = 'none';
  readonly enabled = false;
  verify(): Promise<CaptchaResult> {
    return Promise.resolve({ ok: true });
  }
}

const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export class TurnstileCaptcha extends CaptchaVerifier {
  readonly provider = 'turnstile';
  readonly enabled = true;
  private readonly log = new Logger('Turnstile');

  constructor(
    private readonly secret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    super();
  }

  async verify(token: string | undefined, ip: string | undefined): Promise<CaptchaResult> {
    if (!token) return { ok: false, reason: 'missing token' };
    const body = new URLSearchParams({ secret: this.secret, response: token });
    if (ip) body.set('remoteip', ip);
    try {
      const res = await this.fetchFn(TURNSTILE_URL, { method: 'POST', body, signal: AbortSignal.timeout(5000) });
      const json = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
      return json.success ? { ok: true } : { ok: false, reason: (json['error-codes'] ?? []).join(', ') || 'rejected' };
    } catch (e) {
      // Fail closed: if the check cannot run, the submission is not taken as human.
      this.log.warn(`Turnstile check failed: ${(e as Error).message}`);
      return { ok: false, reason: 'verification unavailable' };
    }
  }
}

@Injectable()
export class CaptchaFactory {
  constructor(private readonly config: ConfigService) {}
  create(): CaptchaVerifier {
    return this.config.get('CAPTCHA_PROVIDER') === 'turnstile'
      ? new TurnstileCaptcha(this.config.getOrThrow<string>('TURNSTILE_SECRET_KEY'))
      : new NoCaptcha();
  }
}
