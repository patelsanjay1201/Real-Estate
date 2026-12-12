import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { toE164 } from '../../leads/phone';
import { CaptureService } from '../capture.service';
import { hashKey } from '../intake-sources.service';
import { extractAlertFields, htmlToLines, type AlertFields } from './alert-parser';

/** Largest email read. Alerts are a few kilobytes; anything far bigger is not an alert. */
export const MAX_EMAIL_BYTES = 2 * 1024 * 1024;
/** How much of an email's text is kept in the source's log. */
const KEPT_TEXT = 5000;
/** An email source key in an address: the +tag of leads+rk_<40 hex>@example.com. */
const KEY_IN_ADDRESS = /\+(rk_[0-9a-f]{40})@/i;

export type EmailOutcome =
  /** A lead was made or an inquiry added to an open lead. */
  | { status: 'CREATED' | 'REPEAT'; intakeId: string; leadId: string }
  /** Logged on the source without making a lead (sender not allowed, details missing). */
  | { status: 'REJECTED'; intakeId: string; reason: string }
  /** This source has already handled the same email. */
  | { status: 'SEEN'; intakeId: string }
  /** Not for any source that takes email (no key, unknown key, switched off, not an email source). Not logged on any organization. */
  | { status: 'IGNORED'; reason: string };

/**
 * Turns one lead-alert email into a lead. The +key in the address it was sent to picks the
 * organization and source, so one platform mailbox serves every organization without mixing them.
 * Then: sender check, the same email once only (Message-ID), labelled fields, and the same lead
 * entry rules as website forms.
 */
@Injectable()
export class EmailIntakeService {
  private readonly logger = new Logger('EmailIntake');
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly capture: CaptureService,
    config: ConfigService,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  async receive(raw: Buffer | string): Promise<EmailOutcome> {
    const size = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.length;
    if (size > MAX_EMAIL_BYTES) return this.ignore(`larger than ${MAX_EMAIL_BYTES} bytes`);
    const mail = await simpleParser(raw, { skipImageLinks: true, skipTextLinks: true });

    const key = findKey(mail);
    if (!key) return this.ignore('no lead source key in the addresses it was sent to', mail);
    const found = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string; source_id: string }[]>`SELECT * FROM intake_source_for_key(${hashKey(key)})`,
    );
    if (!found.length) return this.ignore('unknown lead source key', mail);
    const { organization_id: organizationId, source_id: sourceId } = found[0];
    const source = await this.db.tenant({ organizationId, userId: '' }, (tx) =>
      tx.intakeSource.findFirstOrThrow({
        where: { id: sourceId, organizationId },
        include: { owner: { select: { id: true, status: true } } },
      }),
    );
    if (source.kind !== 'EMAIL') return this.ignore('the key belongs to a source that does not take email', mail);
    if (!source.active) return this.ignore('the lead source is switched off', mail);

    const from = firstAddress(mail.from);
    const subject = (mail.subject ?? '').slice(0, 300);
    const text = bodyText(mail);
    const fields = extractAlertFields(text);
    const externalRef = messageRef(mail, raw);
    const meta = { origin: from ? `email:${from}`.slice(0, 200) : undefined };
    const payload = (extra: Record<string, unknown> = {}): Prisma.InputJsonObject => ({
      ...compact(fields),
      email_from: from ?? null,
      email_subject: subject,
      email_date: mail.date?.toISOString() ?? null,
      ...extra,
    });
    const reject = async (reason: string): Promise<EmailOutcome> => {
      // A rejected email is kept with its text so a person can see what arrived.
      const r = await this.capture.logRejected(
        source,
        'REJECTED',
        reason,
        externalRef,
        payload({ email_text: text.slice(0, KEPT_TEXT) }),
        meta,
      );
      return r.seen ? { status: 'SEEN', intakeId: r.intakeId } : { status: 'REJECTED', intakeId: r.intakeId, reason };
    };

    if (!senderAllowed(from, source.allowedSenders)) return reject(`sender ${from ?? '(none)'} is not on this source's allowed senders`);
    const missing = (['name', 'phone'] as const).filter((f) => !fields[f]);
    if (missing.length) return reject(`could not find the ${missing.join(' or ')} under a label such as ${HINT[missing[0]]}`);
    const phone = toE164(fields.phone!, this.region);
    if (!phone) return reject('phone: not a valid phone number');

    const r = await this.capture.admit(source, {
      name: fields.name!,
      phone,
      email: fields.email,
      city: fields.city,
      message: fields.message,
      // An alert says the person asked about a listing; it does not carry consent to marketing messages.
      whatsappEmailSmsConsent: false,
      consentSource: `Inquiry through "${source.name}" (lead-alert email)`,
      campaign: source.campaign,
      attribution: { intakeSource: source.name, emailSubject: subject || null },
      externalRef,
      payload: payload(),
      meta,
    });
    if (r.status === 'SEEN') return { status: 'SEEN', intakeId: r.intakeId };
    return { status: r.status, intakeId: r.intakeId, leadId: r.leadId! };
  }

  private ignore(reason: string, mail?: ParsedMail): EmailOutcome {
    // No organization is known, so nothing is stored; only the Message-ID is logged, never the content.
    this.logger.warn(`Email ${mail?.messageId ?? '(unparsed)'} ignored: ${reason}`);
    return { status: 'IGNORED', reason };
  }
}

const HINT = { name: 'Name or Buyer Name', phone: 'Mobile or Phone' } as const;

function compact(f: AlertFields) {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as Record<string, string>;
}

function addresses(v: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(v) ? v : v ? [v] : [];
  return list.flatMap((a) => a.value.map((x) => x.address ?? '')).filter(Boolean);
}

function firstAddress(v: AddressObject | undefined) {
  return addresses(v)[0]?.toLowerCase();
}

/** Looks for the key in the envelope headers first (set by the receiving server), then To and Cc. */
function findKey(mail: ParsedMail): string | undefined {
  const headerValues = ['delivered-to', 'x-original-to', 'x-forwarded-to', 'envelope-to', 'x-envelope-to'].flatMap((h) => {
    const v = mail.headers.get(h);
    if (!v) return [];
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    return typeof v === 'object' && 'value' in v ? addresses(v as AddressObject) : [];
  });
  for (const a of [...headerValues, ...addresses(mail.to), ...addresses(mail.cc)]) {
    const m = KEY_IN_ADDRESS.exec(a);
    if (m) return m[1].toLowerCase();
  }
  return undefined;
}

/** The plain-text part, or the HTML part turned into lines (tables keep their cells apart). */
function bodyText(mail: ParsedMail): string {
  if (typeof mail.html === 'string' && mail.html.trim()) return htmlToLines(mail.html);
  return mail.text ?? '';
}

/** The Message-ID identifies an email across resends and re-reads; without one, a hash of the email. */
function messageRef(mail: ParsedMail, raw: Buffer | string): string {
  const id = mail.messageId?.replace(/^<|>$/g, '').trim();
  if (id && id.length <= 120) return `mid:${id}`;
  return `sha256:${createHash('sha256')
    .update(id ?? raw)
    .digest('hex')}`;
}

function senderAllowed(from: string | undefined, allowed: string[]) {
  if (!allowed.length) return true;
  if (!from) return false;
  return allowed.some((a) => (a.startsWith('@') ? from.endsWith(a) : from === a));
}
