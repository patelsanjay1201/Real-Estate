import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { LeadIntake, MetaLeadEvent } from '@reos/db';
import type { Request, Response } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { canSeePii } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import { CaptureService, RECEIVED } from './capture.service';
import { EmailInboxService } from './email/email-inbox.service';
import { GoogleLeadFormService, type GoogleWebhookLead } from './google/google-lead-form.service';
import { MetaLeadsService } from './meta/meta-leads.service';
import { MetaGraph, MetaGraphError } from '../../infrastructure/meta/meta-graph';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import * as D from './intake.dto';
import { IntakeSourcesService, SourceRow } from './intake-sources.service';

const source = (s: SourceRow) => ({
  id: s.id,
  name: s.name,
  kind: s.kind,
  channel: s.channel,
  project: s.project,
  campaign: s.campaign,
  campaignRecord: s.campaignRef,
  owner: s.owner ? { id: s.owner.id, fullName: s.owner.user.fullName, active: s.owner.status === 'ACTIVE' } : null,
  allowedOrigins: s.allowedOrigins,
  allowedSenders: s.allowedSenders,
  metaPageId: s.metaPageId,
  metaFormIds: s.metaFormIds,
  // The token itself never leaves the server; only whether one is saved, and when.
  hasPageToken: s.secretCiphertext !== null,
  pageTokenSetAt: s.secretSetAt,
  whatsappPhoneNumberId: s.whatsappPhoneNumberId,
  whatsappDisplayPhone: s.whatsappDisplayPhone,
  voiceAgentId: s.voiceAgentId,
  redirectUrl: s.redirectUrl,
  active: s.active,
  keyPrefix: s.keyPrefix,
  lastUsedAt: s.lastUsedAt,
  createdAt: s.createdAt,
  version: s.version,
});

/**
 * The intake log shows what arrived and what happened, without the person's details: those live on
 * the lead, where data scope decides who sees them.
 */
const intake = (i: LeadIntake, showText: boolean) => {
  const p = (i.payload ?? {}) as Record<string, unknown>;
  const phone = typeof p.phone === 'string' ? p.phone.replace(/\D/g, '') : '';
  return {
    id: i.id,
    status: i.status,
    reason: i.reason,
    leadId: i.leadId,
    externalRef: i.externalRef,
    phoneLast4: phone ? phone.slice(-4) : null,
    fields: Object.keys(p).filter((k) => k !== 'website' && !/^(email|google|meta)_/.test(k) && k !== 'gclid'),
    consent: p.consent === true,
    // Email alerts: who sent it and the subject; the text only when it was rejected, so a person can see why.
    // Ad platforms: the ids they sent, and the answers to the form's own questions.
    ad: adIds(p),
    email:
      typeof p.email_subject === 'string'
        ? {
            from: typeof p.email_from === 'string' ? p.email_from : null,
            subject: p.email_subject,
            // The text holds the customer's details, so it is hidden from members who see them masked.
            text: showText && i.status === 'REJECTED' && typeof p.email_text === 'string' ? p.email_text : null,
          }
        : null,
    attribution: Object.fromEntries(
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'page_url']
        .filter((k) => typeof p[k] === 'string')
        .map((k) => [k, p[k]]),
    ),
    origin: i.origin,
    createdAt: i.createdAt,
  };
};

const s = (v: unknown) => (typeof v === 'string' ? v : null);

/** The ids an ad platform sent with a lead: Google's form and campaign, or Meta's form and ad. */
function adIds(p: Record<string, unknown>) {
  if (s(p.google_form_id) || s(p.google_campaign_id))
    return { platform: 'google', formId: s(p.google_form_id), campaignId: s(p.google_campaign_id), adId: null };
  if (s(p.meta_leadgen_id)) return { platform: 'meta', formId: s(p.meta_form_id), campaignId: null, adId: s(p.meta_ad_id) };
  return null;
}

const metaEvent = (e: MetaLeadEvent) => ({
  id: e.id,
  leadgenId: e.leadgenId,
  formId: e.formId,
  adId: e.adId,
  status: e.status,
  attempts: e.attempts,
  nextAttemptAt: e.status === 'PENDING' ? e.nextAttemptAt : null,
  lastError: e.lastError,
  intakeId: e.intakeId,
  createdAt: e.createdAt,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

@ApiTags('lead sources')
@ApiBearerAuth()
@Controller('intake-sources')
export class IntakeSourcesController {
  constructor(
    private readonly sources: IntakeSourcesService,
    private readonly capture: CaptureService,
    private readonly inbox: EmailInboxService,
    private readonly meta: MetaLeadsService,
    private readonly graph: MetaGraph,
    private readonly secrets: SecretBox,
  ) {}

  /** The address an email source's alerts go to. Only in the responses that carry the key. */
  private withAddress(r: { source: SourceRow; key: string }) {
    return { data: source(r.source), key: r.key, emailAddress: r.source.kind === 'EMAIL' ? this.inbox.addressFor(r.key) : null };
  }

  @Get()
  @RequirePermissions('intake:read')
  async list(@Tenant() ctx: TenantContext) {
    const rows = await this.sources.list(ctx);
    return {
      data: rows.map((r) => ({ ...source(r.row), last30Days: r.last30Days })),
      spamProtection: { captcha: this.capture.captcha.enabled ? this.capture.captcha.provider : null, honeypot: true, rateLimited: true },
    };
  }

  /** Whether lead-alert emails are being collected, and how the last mailbox check went. */
  @Get('email-inbox')
  @RequirePermissions('intake:read')
  async emailInbox() {
    return { data: await this.inbox.status() };
  }

  /** Whether Meta lead ads can work on this server, and when Meta last called the webhook. */
  @Get('meta-status')
  @RequirePermissions('intake:read')
  async metaStatus() {
    return {
      data: {
        provider: this.graph.configured ? 'graph' : 'none',
        secretsConfigured: this.secrets.configured,
        callbackPath: '/api/v1/ingest/meta-lead-ads',
        lastWebhookAt: await this.meta.lastWebhookAt(),
      },
    };
  }

  @Get('owners')
  @RequirePermissions('intake:manage')
  async owners(@Tenant() ctx: TenantContext) {
    return { data: (await this.sources.owners(ctx)).map((m) => ({ id: m.id, fullName: m.user.fullName })) };
  }

  @Get(':id')
  @RequirePermissions('intake:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: source(await this.sources.get(ctx, id)) };
  }

  /** The key is in this response only. */
  @Post()
  @RequirePermissions('intake:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreateIntakeSourceDto) {
    return this.withAddress(await this.sources.create(ctx, dto));
  }

  @Patch(':id')
  @ApiHeader({ name: 'If-Match', required: false })
  @RequirePermissions('intake:manage')
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateIntakeSourceDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: source(await this.sources.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  /** Issues a new key; the old one stops working. The new key is in this response only. */
  @Post(':id/rotate-key')
  @HttpCode(200)
  @RequirePermissions('intake:manage')
  async rotate(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.withAddress(await this.sources.rotateKey(ctx, id));
  }

  @Get(':id/meta-events')
  @RequirePermissions('intake:read')
  async metaEvents(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.MetaEventQuery) {
    const page = await this.sources.metaEvents(ctx, id, q);
    return { data: page.data.map(metaEvent), page: page.page };
  }

  @Post(':id/meta-events/:eventId/retry')
  @HttpCode(200)
  @RequirePermissions('intake:manage')
  async retryMetaEvent(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    return { data: metaEvent(await this.sources.retryMetaEvent(ctx, id, eventId)) };
  }

  /** Asks Meta to send this Page's new leads to the app, using the saved Page token. */
  @Post(':id/meta-subscribe')
  @HttpCode(200)
  @RequirePermissions('intake:manage')
  async metaSubscribe(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    if (!this.graph.configured)
      throw businessRule('META_NOT_CONFIGURED', 'Meta lead ads are not set up on this server (META_LEADS_PROVIDER is none)');
    const { pageId, token } = await this.sources.metaCredentials(ctx, id);
    try {
      await this.graph.subscribePage(pageId, token);
    } catch (e) {
      if (e instanceof MetaGraphError) throw businessRule('META_ERROR', e.message);
      throw e;
    }
    await this.sources.recordMetaSubscribed(ctx, id);
    return { data: { subscribed: true, pageId } };
  }

  @Get(':id/intakes')
  @RequirePermissions('intake:read')
  async intakes(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.IntakeQuery) {
    const page = await this.sources.intakes(ctx, id, q);
    return { data: page.data.map((i) => intake(i, canSeePii(ctx))), page: page.page };
  }
}

/**
 * Public endpoint for website forms, landing pages and partner systems. Authenticated by the lead
 * source key (header X-Api-Key, or a hidden _key field for plain HTML forms), not by a user.
 */
@ApiTags('lead capture')
@Controller('ingest')
export class CaptureController {
  constructor(
    private readonly capture: CaptureService,
    private readonly google: GoogleLeadFormService,
    private readonly meta: MetaLeadsService,
  ) {}

  /** Meta's webhook check when the callback URL is saved in the Meta app. Answers the challenge as plain text. */
  @Public()
  @Get('meta-lead-ads')
  verifyMeta(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ) {
    res.type('text/plain').send(this.meta.verifyChallenge(mode, token, challenge));
  }

  /** Meta's leadgen notifications, signed with the app secret. Stored at once; the leads are read from Meta in the background. */
  @Public()
  @Post('meta-lead-ads')
  @HttpCode(200)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async metaWebhook(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature?: string) {
    const stored = await this.meta.receiveWebhook(req.rawBody, signature);
    return { received: true, stored };
  }

  /**
   * Google Ads lead form webhook. Set this address as the form's webhook URL and the source's key as
   * its webhook key. Google expects 200 with {} on success; a 4xx is not retried, a 5xx is.
   */
  @Public()
  @Post('google-lead-forms')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async googleLeadForm(@Body() body: GoogleWebhookLead, @Req() req: Request) {
    await this.google.receive(body && typeof body === 'object' ? body : {}, {
      ip: req.ip,
      requestId: typeof req.id === 'string' ? req.id : undefined,
    });
    return {};
  }

  @Public()
  @Post('leads')
  @HttpCode(202)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiHeader({ name: 'X-Api-Key', required: false, description: 'Lead source key; or send it as the _key field' })
  async ingest(
    @Body() body: Record<string, unknown>,
    @Headers('x-api-key') headerKey: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const raw = body && typeof body === 'object' ? body : {};
    const key = headerKey ?? (typeof raw._key === 'string' ? raw._key : undefined);
    const out = await this.capture.capture(key, raw, {
      ip: req.ip,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      requestId: typeof req.id === 'string' ? req.id : undefined,
    });
    // A plain HTML form (not a script) goes on to the thank-you page.
    if (out.redirectUrl && req.is('application/x-www-form-urlencoded')) {
      res.redirect(303, out.redirectUrl);
      return;
    }
    return { data: { status: RECEIVED, reference: out.reference } };
  }
}
