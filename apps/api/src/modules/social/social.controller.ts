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
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { toPage } from '../../common/pagination';
import type { TenantContext } from '../../common/tenant-context';
import { ymd } from '../campaigns/campaign-rules';
import { MediaService, type MediaRow, type UploadedImage } from './media.service';
import * as D from './social.dto';
import { SocialAccountsService, type AccountRow } from './social-accounts.service';
import { SocialPostsService, type PostRow } from './social-posts.service';
import type { CheckResult } from './social-rules';
import { EDITABLE } from './social-rules';
import { SocialSettingsService } from './social-settings.service';

const person = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

/** Never the token: only whether one is saved. */
const account = (a: AccountRow) => ({
  id: a.id,
  platform: a.platform,
  externalId: a.externalId,
  name: a.name,
  username: a.username,
  pageExternalId: a.pageExternalId,
  status: a.status,
  statusReason: a.statusReason,
  connectMethod: a.connectMethod,
  simulated: a.simulated,
  hasToken: !!a.tokenCiphertext,
  tokenExpiresAt: a.tokenExpiresAt,
  grantedPermissions: a.grantedPermissions,
  lastCheckedAt: a.lastCheckedAt,
  connectedBy: person(a.connectedBy),
  connectedAt: a.connectedAt,
  disconnectedAt: a.disconnectedAt,
  projects: a.projects.map((p) => p.project),
  posters: a.posters.map((p) => person(p.member)),
  version: a.version,
});

const media = (m: MediaRow) => ({
  id: m.id,
  originalName: m.originalName,
  contentType: m.contentType,
  sizeBytes: m.sizeBytes,
  jpegSizeBytes: m.jpegSizeBytes,
  width: m.width,
  height: m.height,
  checksum: m.checksum,
  virusScan: { status: m.scanStatus, scannedAt: m.scannedAt, engine: m.scanEngine },
  project: m.project,
  campaign: m.campaign,
  category: m.category,
  rightsOwner: m.rightsOwner,
  licence: m.licence,
  consentNote: m.consentNote,
  archived: m.archived,
  uploadedBy: person(m.uploadedBy),
  uploadedAt: m.createdAt,
  version: m.version,
});

const post = (ctx: TenantContext) => (p: PostRow, checks?: CheckResult[]) => {
  const own = p.authorId === ctx.membershipId;
  const mayChange = ctx.permissions.has('social:manage') && (ctx.scope !== 'OWN' || own);
  const decider = ctx.permissions.has('social:approve') && !own && p.submittedById !== ctx.membershipId;
  const started = p.targets.some((t) => !['WAITING', 'QUEUED', 'HELD'].includes(t.status));
  return {
    id: p.id,
    status: p.status,
    caption: p.caption,
    captionFacebook: p.captionFacebook,
    captionInstagram: p.captionInstagram,
    hashtags: p.hashtags,
    scheduledAt: p.scheduledAt,
    project: p.project ? { id: p.project.id, name: p.project.name, reraNumber: p.project.reraNumber } : null,
    campaign: p.campaign,
    festival: p.festival ? { id: p.festival.id, name: p.festival.name, date: ymd(p.festival.date) } : null,
    needsApproval: p.needsApproval,
    offerDetected: p.offerDetected,
    author: person(p.author),
    submittedBy: person(p.submittedBy),
    submittedAt: p.submittedAt,
    decidedBy: person(p.decidedBy),
    decidedAt: p.decidedAt,
    decisionNote: p.decisionNote,
    cancelledAt: p.cancelledAt,
    media: p.media.map((m) => ({ position: m.position, ...m.media })),
    targets: p.targets.map((t) => ({
      id: t.id,
      account: t.account,
      platform: t.platform,
      status: t.status,
      metaPostId: t.metaPostId,
      permalink: t.permalink,
      attempts: t.attempts,
      nextAttemptAt: t.nextAttemptAt,
      lastError: t.lastError,
      publishedAt: t.publishedAt,
      manual: t.manual,
      allowed: {
        retry:
          ctx.permissions.has('social:publish') &&
          ['FAILED', 'HELD', 'CHECK_NEEDED'].includes(t.status) &&
          !['DRAFT', 'WAITING_APPROVAL', 'CANCELLED'].includes(p.status),
        markPublished:
          ctx.permissions.has('social:publish') &&
          ['FAILED', 'HELD', 'CHECK_NEEDED', 'QUEUED'].includes(t.status) &&
          !['DRAFT', 'WAITING_APPROVAL', 'CANCELLED'].includes(p.status),
      },
    })),
    ...(checks ? { checks } : {}),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    version: p.version,
    allowed: {
      edit: mayChange && EDITABLE.includes(p.status) && !started,
      submit: mayChange && p.status === 'DRAFT' && ctx.permissions.has('social:publish'),
      approve: decider && p.status === 'WAITING_APPROVAL',
      sendBack: decider && (p.status === 'WAITING_APPROVAL' || (p.status === 'SCHEDULED' && !started)),
      cancel: mayChange && ['DRAFT', 'WAITING_APPROVAL', 'SCHEDULED', 'PUBLISHING'].includes(p.status),
    },
  };
};

const UPLOAD_CAP = (Number(process.env.MEDIA_MAX_MB ?? 20) + 1) * 1024 * 1024;

@ApiTags('social')
@ApiBearerAuth()
@Controller('social')
export class SocialController {
  constructor(
    private readonly accounts: SocialAccountsService,
    private readonly posts: SocialPostsService,
    private readonly settings: SocialSettingsService,
  ) {}

  // ─── Accounts ───────────────────────────────────────────────────────────

  @Get('accounts')
  @RequirePermissions('social:read')
  async listAccounts(@Tenant() ctx: TenantContext, @Query('includeDisconnected') all?: string) {
    return { data: (await this.accounts.list(ctx, all === 'true')).map(account), setup: this.accounts.setup() };
  }

  @Post('accounts/facebook/start')
  @HttpCode(200)
  @RequirePermissions('social:connect')
  async start(@Tenant() ctx: TenantContext) {
    return { data: await this.accounts.start(ctx) };
  }

  @Post('accounts/facebook/callback')
  @HttpCode(200)
  @RequirePermissions('social:connect')
  async callback(@Tenant() ctx: TenantContext, @Body() dto: D.FacebookCallbackDto) {
    return { data: await this.accounts.callback(ctx, dto) };
  }

  @Post('accounts/connect')
  @RequirePermissions('social:connect')
  async connect(@Tenant() ctx: TenantContext, @Body() dto: D.ConnectAccountsDto) {
    return { data: (await this.accounts.connect(ctx, dto)).map(account) };
  }

  @Post('accounts/:id/disconnect')
  @HttpCode(200)
  @RequirePermissions('social:connect')
  async disconnect(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.accounts.disconnect(ctx, id);
    return { data: account(r.account), steps: r.steps };
  }

  @Post('accounts/:id/check')
  @HttpCode(200)
  @RequirePermissions('social:connect')
  async check(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: account(await this.accounts.check(ctx, id)) };
  }

  @Get('accounts/:id/simulated-feed')
  @RequirePermissions('social:read')
  async simulatedFeed(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.accounts.simulatedFeed(ctx, id), simulated: true };
  }

  @Put('accounts/:id/projects')
  @RequirePermissions('social:connect')
  async access(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.AccountAccessDto) {
    return { data: account(await this.accounts.setAccess(ctx, id, dto)) };
  }

  // ─── Posts ──────────────────────────────────────────────────────────────

  @Get('posts')
  @RequirePermissions('social:read')
  async listPosts(@Tenant() ctx: TenantContext, @Query() q: D.PostQuery) {
    return toPage(await this.posts.list(ctx, q), q.limit, (p) => post(ctx)(p));
  }

  @Post('posts')
  @RequirePermissions('social:manage')
  async create(@Tenant() ctx: TenantContext, @Body() dto: D.CreatePostDto) {
    const r = await this.posts.create(ctx, dto);
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Get('posts/:id')
  @RequirePermissions('social:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.posts.get(ctx, id);
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Patch('posts/:id')
  @RequirePermissions('social:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdatePostDto,
    @Headers('if-match') m?: string,
  ) {
    const r = await this.posts.update(ctx, id, dto, parseIfMatch(m));
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Post('posts/:id/submit')
  @HttpCode(200)
  @RequirePermissions('social:manage')
  async submit(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') m?: string) {
    const r = await this.posts.submit(ctx, id, parseIfMatch(m));
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Post('posts/:id/approve')
  @HttpCode(200)
  @RequirePermissions('social:approve')
  async approve(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.DecisionDto,
    @Headers('if-match') m?: string,
  ) {
    const r = await this.posts.approve(ctx, id, dto, parseIfMatch(m));
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Post('posts/:id/send-back')
  @HttpCode(200)
  @RequirePermissions('social:approve')
  async sendBack(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.SendBackDto,
    @Headers('if-match') m?: string,
  ) {
    const r = await this.posts.sendBack(ctx, id, dto, parseIfMatch(m));
    return { data: post(ctx)(r.post, r.checks) };
  }

  @Post('posts/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('social:manage')
  async cancel(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') m?: string) {
    const r = await this.posts.cancel(ctx, id, parseIfMatch(m));
    return { data: post(ctx)(r.post) };
  }

  @Post('targets/:id/retry')
  @HttpCode(200)
  @RequirePermissions('social:publish')
  async retry(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: post(ctx)(await this.posts.retryTarget(ctx, id)) };
  }

  @Post('targets/:id/mark-published')
  @HttpCode(200)
  @RequirePermissions('social:publish')
  async markPublished(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.MarkPublishedDto) {
    return { data: post(ctx)(await this.posts.markPublished(ctx, id, dto)) };
  }

  // ─── Settings ───────────────────────────────────────────────────────────

  @Get('settings')
  @RequirePermissions('social:read')
  async getSettings(@Tenant() ctx: TenantContext) {
    const s = await this.settings.settings(ctx);
    return {
      data: {
        postApproval: s.postApproval,
        latePublishMinutes: s.latePublishMinutes,
        publishMaxAttempts: s.publishMaxAttempts,
        version: s.version,
      },
    };
  }

  @Put('settings')
  @RequirePermissions('social:manage')
  async putSettings(@Tenant() ctx: TenantContext, @Body() dto: D.SocialSettingsDto, @Headers('if-match') m?: string) {
    const s = await this.settings.saveSettings(ctx, dto, parseIfMatch(m));
    return {
      data: {
        postApproval: s.postApproval,
        latePublishMinutes: s.latePublishMinutes,
        publishMaxAttempts: s.publishMaxAttempts,
        version: s.version,
      },
    };
  }
}

type FestivalRow = Awaited<ReturnType<SocialSettingsService['festivals']>>[number];
const festival = (f: FestivalRow) => ({
  id: f.id,
  name: f.name,
  date: ymd(f.date),
  year: f.year,
  reminderDays: f.reminderDays,
  confirmedBy: person(f.confirmedBy),
  confirmedAt: f.confirmedAt,
  remindedAt: f.remindedAt,
  posts: f.posts,
});
type RuleRow = Awaited<ReturnType<SocialSettingsService['complianceRules']>>[number];
const rule = (r: RuleRow) => ({ id: r.id, kind: r.kind, value: r.value, project: r.project, active: r.active, createdAt: r.createdAt });

@ApiTags('social')
@ApiBearerAuth()
@Controller()
export class FestivalsController {
  constructor(private readonly settings: SocialSettingsService) {}

  @Get('festivals')
  @RequirePermissions('social:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.FestivalQuery) {
    return { data: (await this.settings.festivals(ctx, q.year)).map(festival) };
  }

  @Put('festivals')
  @RequirePermissions('social:manage')
  async save(@Tenant() ctx: TenantContext, @Body() dto: D.FestivalsDto) {
    return { data: (await this.settings.saveFestivals(ctx, dto)).map(festival) };
  }

  @Get('compliance-rules')
  @RequirePermissions('social:read')
  async rules(@Tenant() ctx: TenantContext) {
    return { data: (await this.settings.complianceRules(ctx)).map(rule) };
  }

  @Put('compliance-rules')
  @RequirePermissions('social:manage')
  async saveRules(@Tenant() ctx: TenantContext, @Body() dto: D.ComplianceRulesDto) {
    return { data: (await this.settings.saveComplianceRules(ctx, dto)).map(rule) };
  }
}

@ApiTags('media')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** Meta fetches post images here. The signed token is the only permission; anything wrong with it is a 404. */
  @Get('signed/:token')
  @Public()
  @SkipThrottle()
  async signed(@Param('token') token: string, @Res() res: Response) {
    const { media: m, stream } = await this.media.signedContent(token);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(m.jpegSizeBytes));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.pipe(res);
  }

  @Get()
  @RequirePermissions('social:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.MediaQuery) {
    return toPage(await this.media.list(ctx, q), q.limit, media);
  }

  @Post()
  @RequirePermissions('media:manage')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' }, category: { type: 'string' } },
    },
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_CAP, files: 1, fields: 10 } }))
  async upload(@Tenant() ctx: TenantContext, @UploadedFile() file: UploadedImage | undefined, @Body() dto: D.UploadMediaDto) {
    return { data: media(await this.media.upload(ctx, file, dto)) };
  }

  @Get(':id')
  @RequirePermissions('social:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: media(await this.media.get(ctx, id)) };
  }

  @Patch(':id')
  @RequirePermissions('media:manage')
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateMediaDto,
    @Headers('if-match') m?: string,
  ) {
    return { data: media(await this.media.update(ctx, id, dto, parseIfMatch(m))) };
  }

  @Get(':id/file')
  @RequirePermissions('social:read')
  async file(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.MediaFileQuery, @Res() res: Response) {
    const variant = q.variant ?? 'jpeg';
    const { media: m, stream, contentType } = await this.media.content(ctx, id, variant);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(variant === 'jpeg' ? m.jpegSizeBytes : m.sizeBytes));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.pipe(res);
  }
}
