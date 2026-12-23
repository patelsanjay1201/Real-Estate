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
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import { toPage } from '../../common/pagination';
import { piiFor } from '../../common/pii';
import { sendFile } from '../../common/send-file';
import type { TenantContext } from '../../common/tenant-context';
import { type IncomingFile, TicketFilesService } from './ticket-files.service';
import { isActive, lateness, MAX_FILES, reopenUntil } from './ticket-rules';
import { TicketSettingsService } from './ticket-settings.service';
import * as D from './tickets.dto';
import { type MessageRow, type TicketRow, TicketsService } from './tickets.service';

/** Optional optimistic lock: If-Match: "<version>" (quotes optional). */
function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

/** Files stay in memory. One more than allowed gets through, so the service can give the friendly error. */
export const ticketFiles = () =>
  FilesInterceptor('files', MAX_FILES + 1, {
    limits: { fileSize: (Number(process.env.DOCUMENT_MAX_MB ?? 15) + 1) * 1024 * 1024, files: MAX_FILES + 1, fields: 10 },
  });

const who = (m: { id: string; status: string; user: { fullName: string } } | null) =>
  m ? { id: m.id, fullName: m.user.fullName, active: m.status === 'ACTIVE' } : null;

const ticket = (ctx: TenantContext) => (t: TicketRow) => {
  const pii = piiFor(ctx);
  const manage = ctx.permissions.has('ticket:manage');
  const reopenable = t.status === 'RESOLVED' && !!t.resolvedAt && reopenUntil(t.resolvedAt) > new Date();
  return {
    id: t.id,
    number: `TK-${t.number}`,
    subject: t.subject,
    category: t.category,
    priority: t.priority,
    status: t.status,
    needsReply: t.needsReply,
    customer: { name: t.contact.fullName, phone: pii.phone(t.contact.phone), email: pii.email(t.contact.email) },
    /** Without portal access the customer cannot read replies: someone must tell them. */
    customerInPortal: t.contact.portal?.status === 'ACTIVE',
    leadId: t.leadId,
    booking: t.booking
      ? { id: t.booking.id, number: `BK-${t.booking.number}`, project: t.booking.project.name, unit: t.booking.unit.unitNumber }
      : null,
    assignee: who(t.assignee),
    raisedBy: t.raisedBy ? { kind: 'MEMBER', fullName: t.raisedBy.user.fullName } : { kind: 'CUSTOMER', fullName: t.contact.fullName },
    firstResponseDueAt: t.firstResponseDueAt,
    firstRespondedAt: t.raisedBy ? null : t.firstRespondedAt,
    resolveDueAt: t.resolveDueAt,
    ...lateness(t),
    waitingSince: t.waitingSince,
    resolvedAt: t.resolvedAt,
    resolvedBy: who(t.resolvedBy),
    closedAt: t.closedAt,
    reopenCount: t.reopenCount,
    rating: t.rating ? { stars: t.rating, comment: t.ratingComment, at: t.ratedAt } : null,
    createdAt: t.createdAt,
    version: t.version,
    allowed: {
      edit: manage && t.status !== 'CLOSED',
      reply: manage && t.status !== 'CLOSED',
      changeStatus: manage && isActive(t.status),
      resolve: manage && isActive(t.status),
      reopen: manage && reopenable,
      close: manage && t.status !== 'CLOSED',
    },
  };
};

const message = (m: MessageRow) => ({
  id: m.id,
  author: m.author,
  kind: m.kind,
  by: m.member?.user.fullName ?? null,
  body: m.body,
  customerNotifiedAt: m.customerNotifiedAt,
  createdAt: m.createdAt,
  files: m.attachments.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
    virusScan: a.scanStatus,
  })),
});

@ApiTags('tickets')
@ApiBearerAuth()
@Controller('tickets')
export class TicketsController {
  constructor(
    private readonly tickets: TicketsService,
    private readonly settings: TicketSettingsService,
    private readonly files: TicketFilesService,
  ) {}

  @Get()
  @RequirePermissions('ticket:read')
  async list(@Tenant() ctx: TenantContext, @Query() q: D.TicketQuery) {
    return toPage(await this.tickets.list(ctx, q), q.limit, ticket(ctx));
  }

  @Get('summary')
  @RequirePermissions('ticket:read')
  async summary(@Tenant() ctx: TenantContext) {
    return { data: await this.tickets.summary(ctx) };
  }

  /** What the forms need: who can take a ticket, and whether files can be added. */
  @Get('options')
  @RequirePermissions('ticket:manage')
  async options(@Tenant() ctx: TenantContext) {
    const assignees = (await this.tickets.assignees(ctx)).map((m) => ({ id: m.id, fullName: m.user.fullName }));
    return { data: { assignees, files: this.files.options() } };
  }

  @Get('settings')
  @RequirePermissions('ticket:configure')
  async getSettings(@Tenant() ctx: TenantContext) {
    return { data: await this.settings.get(ctx) };
  }

  @Put('settings')
  @RequirePermissions('ticket:configure')
  async saveSettings(@Tenant() ctx: TenantContext, @Body() dto: D.TicketSettingsDto) {
    return { data: await this.settings.save(ctx, dto) };
  }

  @Get('files/:fileId/content')
  @RequirePermissions('ticket:read')
  async content(@Tenant() ctx: TenantContext, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    const { file, stream } = await this.tickets.content(ctx, fileId);
    sendFile(res, file, stream);
  }

  @Get(':id')
  @RequirePermissions('ticket:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.tickets.get(ctx, id);
    return { data: { ...ticket(ctx)(r.ticket), messages: r.messages.map(message) } };
  }

  @Patch(':id')
  @RequirePermissions('ticket:manage')
  @ApiHeader({ name: 'If-Match', required: false, description: 'Record version; the update fails with 412 if it changed' })
  async update(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.UpdateTicketDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: ticket(ctx)(await this.tickets.update(ctx, id, dto, parseIfMatch(ifMatch))) };
  }

  /** JSON, or multipart/form-data with up to three `files`. */
  @Post(':id/messages')
  @RequirePermissions('ticket:manage')
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(ticketFiles())
  async message(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.MessageDto,
    @UploadedFiles() files?: IncomingFile[],
  ) {
    return { data: ticket(ctx)(await this.tickets.message(ctx, id, dto, files)) };
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermissions('ticket:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async status(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.TicketStatusDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: ticket(ctx)(await this.tickets.setStatus(ctx, id, dto.status, parseIfMatch(ifMatch))) };
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermissions('ticket:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async resolve(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.TicketTextDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: ticket(ctx)(await this.tickets.resolve(ctx, id, dto.message, parseIfMatch(ifMatch))) };
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermissions('ticket:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async reopen(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.TicketTextDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: ticket(ctx)(await this.tickets.reopen(ctx, id, dto.message, parseIfMatch(ifMatch))) };
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermissions('ticket:manage')
  @ApiHeader({ name: 'If-Match', required: false })
  async close(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.TicketTextDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: ticket(ctx)(await this.tickets.close(ctx, id, dto.message, parseIfMatch(ifMatch))) };
  }
}

/** Raising a ticket for a customer, from their lead. */
@ApiTags('tickets')
@ApiBearerAuth()
@Controller('leads/:id/tickets')
export class LeadTicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Post()
  @RequirePermissions('ticket:manage')
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(ticketFiles())
  async raise(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.CreateTicketDto,
    @UploadedFiles() files?: IncomingFile[],
  ) {
    return { data: ticket(ctx)(await this.tickets.raise(ctx, id, dto, files)) };
  }
}
