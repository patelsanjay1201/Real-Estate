import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/decorators';
import { PageQuery, toPage } from '../../common/pagination';
import { sendFile } from '../../common/send-file';
import { Customer, type CustomerContext, PortalGuard } from '../portal/portal.guard';
import { PortalTicketsService } from './portal-tickets.service';
import { type IncomingFile, TicketFilesService } from './ticket-files.service';
import { isActive, reopenUntil } from './ticket-rules';
import { ticketFiles } from './tickets.controller';
import * as D from './tickets.dto';

type Rows = Awaited<ReturnType<PortalTicketsService['list']>>;
type Detail = Awaited<ReturnType<PortalTicketsService['get']>>;

const ticket = (t: Rows[number]) => {
  const until = t.status === 'RESOLVED' && t.resolvedAt ? reopenUntil(t.resolvedAt) : null;
  const reopenable = !!until && until > new Date();
  return {
    id: t.id,
    number: `TK-${t.number}`,
    subject: t.subject,
    category: t.category,
    status: t.status,
    booking: t.booking
      ? { id: t.booking.id, number: `BK-${t.booking.number}`, project: t.booking.project.name, unit: t.booking.unit.unitNumber }
      : null,
    createdAt: t.createdAt,
    resolvedAt: t.resolvedAt,
    closedAt: t.closedAt,
    reopenUntil: reopenable ? until : null,
    rating: t.rating ? { stars: t.rating, comment: t.ratingComment } : null,
    allowed: { reply: isActive(t.status) || reopenable, rate: !!t.resolvedAt && !t.rating },
  };
};

const detail = (r: Detail) => ({
  ...ticket(r.ticket),
  messages: r.messages.map((m) => ({
    id: m.id,
    mine: m.author === 'CUSTOMER',
    kind: m.kind,
    body: m.body,
    createdAt: m.createdAt,
    files: m.attachments,
  })),
});

/** Customers: raise a request, follow it, reply and rate how it was handled. */
@ApiTags('portal')
@ApiBearerAuth()
@Public()
@UseGuards(PortalGuard)
@Controller('portal/tickets')
export class PortalTicketsController {
  constructor(
    private readonly tickets: PortalTicketsService,
    private readonly files: TicketFilesService,
  ) {}

  @Get()
  async list(@Customer() c: CustomerContext, @Query() q: PageQuery) {
    return toPage(await this.tickets.list(c, q), q.limit, ticket);
  }

  @Get('options')
  options() {
    return { data: { files: this.files.options() } };
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(ticketFiles())
  async raise(@Customer() c: CustomerContext, @Body() dto: D.PortalCreateTicketDto, @UploadedFiles() files?: IncomingFile[]) {
    return { data: detail(await this.tickets.raise(c, dto, files)) };
  }

  @Get('files/:fileId/content')
  async content(@Customer() c: CustomerContext, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    const { file, stream } = await this.tickets.content(c, fileId);
    sendFile(res, file, stream);
  }

  @Get(':id')
  async get(@Customer() c: CustomerContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: detail(await this.tickets.get(c, id)) };
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(ticketFiles())
  async reply(
    @Customer() c: CustomerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.PortalMessageDto,
    @UploadedFiles() files?: IncomingFile[],
  ) {
    return { data: detail(await this.tickets.reply(c, id, dto.message, files)) };
  }

  @Post(':id/rating')
  async rate(@Customer() c: CustomerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RatingDto) {
    return { data: detail(await this.tickets.rate(c, id, dto)) };
  }
}
