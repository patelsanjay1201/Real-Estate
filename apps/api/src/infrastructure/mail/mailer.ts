import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

/** Email port. The adapter is chosen by EMAIL_PROVIDER; see docs/integrations.md. */
export abstract class Mailer {
  abstract send(mail: OutboundEmail): Promise<{ delivered: boolean }>;
}

/**
 * EMAIL_PROVIDER=log (default). Never pretends to deliver: outside production it
 * logs the message for local testing; in production it warns that email is not configured.
 */
@Injectable()
export class LogMailer extends Mailer {
  private readonly logger = new Logger('Mailer');
  constructor(private readonly production: boolean) {
    super();
  }

  send(mail: OutboundEmail): Promise<{ delivered: boolean }> {
    if (this.production) {
      this.logger.warn(`Email to ${mail.to} NOT sent: EMAIL_PROVIDER is not configured`);
    } else {
      this.logger.log(`[dev, not delivered] To: ${mail.to} | ${mail.subject}\n${mail.text}`);
    }
    return Promise.resolve({ delivered: false });
  }
}

/**
 * EMAIL_PROVIDER=smtp. Works with any SMTP server: Mailpit locally, or a free
 * SMTP account (Gmail, Brevo) and later SES or SendGrid in production.
 */
export class SmtpMailer extends Mailer {
  private readonly transport: Transporter;
  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    super();
    this.transport = createTransport(smtpUrl);
  }

  async send(mail: OutboundEmail) {
    await this.transport.sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text });
    return { delivered: true };
  }
}

@Global()
@Module({
  providers: [
    {
      provide: Mailer,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Mailer => {
        const provider = config.get<string>('EMAIL_PROVIDER') ?? 'log';
        if (provider === 'smtp') return new SmtpMailer(config.getOrThrow<string>('SMTP_URL'), config.getOrThrow<string>('EMAIL_FROM'));
        return new LogMailer(config.get('NODE_ENV') === 'production');
      },
    },
  ],
  exports: [Mailer],
})
export class MailModule {}
