import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Sending failed. Never contains credentials. */
export class SmsError extends Error {}

/**
 * One-time codes by SMS or WhatsApp (ADR 0005, 0030). The adapter is chosen by SMS_PROVIDER:
 * none (not connected), log (development only: prints, delivers nothing), twilio (SMS, paid),
 * whatsapp (a WhatsApp Business authentication template, paid per message by Meta).
 */
export interface SmsSender {
  readonly provider: 'none' | 'log' | 'twilio' | 'whatsapp';
  /** Whether codes can be sent at all. */
  readonly configured: boolean;
  /** Sends the code to an E.164 number. Throws SmsError when the provider refuses or cannot be reached. */
  sendCode(to: string, code: string): Promise<{ delivered: boolean }>;
}

class NoSms implements SmsSender {
  readonly provider = 'none' as const;
  readonly configured = false;
  sendCode(): Promise<{ delivered: boolean }> {
    return Promise.reject(new SmsError('SMS and WhatsApp codes are not connected'));
  }
}

/** Development only (refused in production by the factory): prints the code and says it was not delivered. */
class LogSms implements SmsSender {
  readonly provider = 'log' as const;
  readonly configured = true;
  private readonly logger = new Logger('Sms');
  sendCode(to: string, code: string) {
    this.logger.log(`[dev, not delivered] SMS code for ${to}: ${code}`);
    return Promise.resolve({ delivered: false });
  }
}

const message = (code: string) => `${code} is your Real Estate OS sign-in code. It expires in 10 minutes. Do not share it.`;

class TwilioSms implements SmsSender {
  readonly provider = 'twilio' as const;
  readonly configured = true;
  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    private readonly from: string,
    private readonly baseUrl: string,
  ) {}
  async sendCode(to: string, code: string) {
    const res = await fetch(`${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: this.from, Body: message(code) }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new SmsError('The SMS provider could not be reached');
    });
    if (!res.ok) throw new SmsError(`The SMS provider refused the message (HTTP ${res.status})`);
    return { delivered: true };
  }
}

/** A WhatsApp authentication template: the code fills the body and the copy-code button. */
class WhatsAppOtp implements SmsSender {
  readonly provider = 'whatsapp' as const;
  readonly configured = true;
  constructor(
    private readonly graphUrl: string,
    private readonly phoneNumberId: string,
    private readonly token: string,
    private readonly template: string,
    private readonly language: string,
  ) {}
  async sendCode(to: string, code: string) {
    const res = await fetch(`${this.graphUrl}/${encodeURIComponent(this.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: to.replace(/^\+/, ''),
        type: 'template',
        template: {
          name: this.template,
          language: { code: this.language },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
          ],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new SmsError('WhatsApp could not be reached');
    });
    if (!res.ok) throw new SmsError(`WhatsApp refused the message (HTTP ${res.status})`);
    return { delivered: true };
  }
}

@Injectable()
export class SmsFactory {
  readonly sender: SmsSender;

  constructor(config: ConfigService) {
    const provider = config.get<string>('SMS_PROVIDER') ?? 'none';
    const production = config.get('NODE_ENV') === 'production';
    if (provider === 'twilio') {
      this.sender = new TwilioSms(
        config.getOrThrow('TWILIO_ACCOUNT_SID'),
        config.getOrThrow('TWILIO_AUTH_TOKEN'),
        config.getOrThrow('TWILIO_FROM'),
        config.get<string>('TWILIO_API_URL') ?? 'https://api.twilio.com',
      );
    } else if (provider === 'whatsapp') {
      const graph = `${config.get<string>('META_GRAPH_URL') ?? 'https://graph.facebook.com'}/${config.get<string>('META_GRAPH_VERSION') ?? 'v25.0'}`;
      this.sender = new WhatsAppOtp(
        graph,
        config.getOrThrow('WHATSAPP_OTP_PHONE_NUMBER_ID'),
        config.getOrThrow('WHATSAPP_OTP_ACCESS_TOKEN'),
        config.getOrThrow('WHATSAPP_OTP_TEMPLATE'),
        config.get<string>('WHATSAPP_OTP_LANGUAGE') ?? 'en',
      );
    } else if (provider === 'log' && !production) {
      this.sender = new LogSms();
    } else {
      this.sender = new NoSms();
    }
  }
}
