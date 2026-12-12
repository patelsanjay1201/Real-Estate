import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@reos/db';
import { businessRule, forbidden } from '../../../common/errors';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { toE164 } from '../../leads/phone';
import { CaptureService } from '../capture.service';
import { hashKey } from '../intake-sources.service';

/**
 * One lead as Google Ads posts it to a lead form webhook. Field names follow Google's WebhookLead
 * (https://developers.google.com/google-ads/webhook/docs/implementation). Only the ones used here.
 */
export interface GoogleWebhookLead {
  lead_id?: unknown;
  google_key?: unknown;
  is_test?: unknown;
  form_id?: unknown;
  campaign_id?: unknown;
  adgroup_id?: unknown;
  creative_id?: unknown;
  gcl_id?: unknown;
  user_column_data?: unknown;
}

export type GoogleOutcome = { status: 'CREATED' | 'REPEAT' | 'SEEN' | 'TEST'; reference: string };

/** Columns read into the contact. Everything else the form asked is kept in the lead's requirements. */
const KNOWN = new Set(['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'PHONE_NUMBER', 'EMAIL', 'WORK_EMAIL', 'CITY']);
const str = (v: unknown, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : undefined);

/**
 * Leads from Google Ads lead forms. The form's webhook key is this source's key: it picks the
 * organization and source. Test data from Google Ads is logged as TEST and never becomes a lead.
 * Google may deliver a lead more than once, so lead_id is the submission's externalRef.
 */
@Injectable()
export class GoogleLeadFormService {
  private readonly region: string;

  constructor(
    private readonly db: PrismaService,
    private readonly capture: CaptureService,
    config: ConfigService,
  ) {
    this.region = config.get<string>('DEFAULT_PHONE_REGION') ?? 'IN';
  }

  async receive(body: GoogleWebhookLead, meta: { ip?: string; requestId?: string }): Promise<GoogleOutcome> {
    const key = str(body.google_key, 200);
    if (!key)
      throw new UnauthorizedException({ code: 'KEY_REQUIRED', message: 'google_key is missing: set the webhook key on the lead form' });
    const found = await this.db.global(
      (tx) => tx.$queryRaw<{ organization_id: string; source_id: string }[]>`SELECT * FROM intake_source_for_key(${hashKey(key)})`,
    );
    if (!found.length) throw new UnauthorizedException({ code: 'INVALID_KEY', message: 'This webhook key is not valid' });
    const { organization_id: organizationId, source_id: sourceId } = found[0];
    await this.capture.rateLimit(sourceId);
    const source = await this.db.tenant({ organizationId, userId: '' }, (tx) =>
      tx.intakeSource.findFirstOrThrow({
        where: { id: sourceId, organizationId },
        include: { owner: { select: { id: true, status: true } } },
      }),
    );
    if (!source.active) throw forbidden('This lead source is switched off');
    if (source.kind !== 'GOOGLE_LEAD_FORM') {
      throw new HttpException(
        { code: 'WRONG_SOURCE_KIND', message: 'This key does not belong to a Google Ads lead form source' },
        HttpStatus.FORBIDDEN,
      );
    }

    const leadId = str(body.lead_id, 120);
    const columns = readColumns(body.user_column_data);
    const ids = {
      google_form_id: str(body.form_id, 40) ?? null,
      google_campaign_id: str(body.campaign_id, 40) ?? null,
      google_adgroup_id: str(body.adgroup_id, 40) ?? null,
      google_creative_id: str(body.creative_id, 40) ?? null,
      gclid: str(body.gcl_id, 200) ?? null,
    };
    const name = columns.get('FULL_NAME') ?? ([columns.get('FIRST_NAME'), columns.get('LAST_NAME')].filter(Boolean).join(' ') || undefined);
    const email = columns.get('EMAIL') ?? columns.get('WORK_EMAIL');
    const other = [...columns].filter(([k]) => !KNOWN.has(k));
    const payload: Prisma.InputJsonObject = {
      ...(name ? { name } : {}),
      ...(columns.get('PHONE_NUMBER') ? { phone: columns.get('PHONE_NUMBER')! } : {}),
      ...(email ? { email } : {}),
      ...(columns.get('CITY') ? { city: columns.get('CITY')! } : {}),
      ...(other.length ? { answers: Object.fromEntries(other) } : {}),
      ...ids,
    };
    const logMeta = { ip: meta.ip, origin: 'google-ads', requestId: meta.requestId };

    if (body.is_test === true || body.is_test === 'true') {
      // "Send test data" in Google Ads. Logged so you can see the connection works; never a lead.
      const r = await this.capture.logRejected(
        source,
        'TEST',
        'Test data sent from Google Ads',
        leadId ? `test:${leadId}` : null,
        payload,
        logMeta,
      );
      return { status: 'TEST', reference: r.intakeId };
    }
    const externalRef = leadId ? `google:${leadId}` : null;
    const reject = async (reason: string): Promise<never> => {
      await this.capture.logRejected(source, 'REJECTED', reason, externalRef, payload, logMeta);
      throw businessRule('VALIDATION_FAILED', reason);
    };
    if (!leadId) await reject('lead_id is missing');
    if (!name) await reject('the form has no name column (FULL_NAME, or FIRST_NAME and LAST_NAME)');
    const phone = toE164(columns.get('PHONE_NUMBER') ?? '', this.region);
    if (!phone)
      await reject(columns.get('PHONE_NUMBER') ? 'phone: not a valid phone number' : 'the form has no phone number column (PHONE_NUMBER)');

    const r = await this.capture.admit(source, {
      name: name!.slice(0, 120),
      phone: phone!,
      email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : undefined,
      city: columns.get('CITY')?.slice(0, 80),
      message: other.length ? other.map(([k, v]) => `${label(k)}: ${v}`).join('\n') : undefined,
      // Submitting an ad's lead form asks for a call back; it is not consent to marketing messages.
      whatsappEmailSmsConsent: false,
      consentSource: `Google Ads lead form "${source.name}"`,
      campaign: source.campaign,
      attribution: { intakeSource: source.name, ...ids },
      externalRef,
      payload,
      meta: logMeta,
    });
    return { status: r.status, reference: r.intakeId };
  }
}

/** user_column_data → column_id (upper case): value. Entries of an unexpected shape are skipped. */
function readColumns(v: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(v)) return out;
  for (const c of v.slice(0, 50)) {
    if (!c || typeof c !== 'object') continue;
    const id = str((c as Record<string, unknown>).column_id, 80);
    const value = str((c as Record<string, unknown>).string_value, 1000);
    if (id && value && ![...id].some((ch) => ch.charCodeAt(0) < 32) && !out.has(id.toUpperCase())) out.set(id.toUpperCase(), value);
  }
  return out;
}

/** BUDGET_RANGE → Budget range; what_is_your_budget? → What is your budget? */
function label(id: string) {
  const s = id
    .toLowerCase()
    .replace(/[_.-]+/g, ' ')
    .trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
