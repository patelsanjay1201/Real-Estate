import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequirePermissions, Tenant } from '../../common/decorators';
import { businessRule } from '../../common/errors';
import type { TenantContext } from '../../common/tenant-context';
import * as D from './documents.dto';
import { type DocumentRow, DocumentsService, type UploadedFile as File } from './documents.service';

const person = (m: { id: string; user: { fullName: string } } | null) => (m ? { id: m.id, fullName: m.user.fullName } : null);

const document = (d: DocumentRow) => ({
  id: d.id,
  leadId: d.leadId,
  category: d.category,
  fileName: d.fileName,
  contentType: d.contentType,
  sizeBytes: d.sizeBytes,
  sha256: d.sha256,
  note: d.note,
  status: d.status,
  /** CLEAN: checked by the virus scanner. NOT_SCANNED: stored while no scanner was connected. */
  virusScan: { status: d.scanStatus, scannedAt: d.scannedAt, engine: d.scanEngine },
  booking: d.booking ? { id: d.booking.id, number: `BK-${d.booking.number}` } : null,
  onboardingStep: d.onboardingStep,
  uploadedBy: person(d.uploadedBy),
  uploadedAt: d.createdAt,
  reviewedBy: person(d.reviewedBy),
  reviewedAt: d.reviewedAt,
  rejectionReason: d.rejectionReason,
  archivedAt: d.archivedAt,
  archiveReason: d.archiveReason,
  version: d.version,
});

function parseIfMatch(h?: string): number | undefined {
  if (h === undefined || h === '') return undefined;
  const v = Number(h.replace(/^W\//, '').replace(/"/g, ''));
  if (!Number.isInteger(v) || v < 0) throw businessRule('INVALID_IF_MATCH', 'If-Match must be the record version');
  return v;
}

/** Files stay in memory (multer's default without a folder). Multer's own cap, a little above the configured limit; the service gives the friendly error. */
const UPLOAD_CAP = (Number(process.env.DOCUMENT_MAX_MB ?? 15) + 1) * 1024 * 1024;

@ApiTags('documents')
@ApiBearerAuth()
@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get('documents/storage')
  @RequirePermissions('document:read')
  async storage() {
    return { data: await this.documents.status() };
  }

  @Get('leads/:id/documents')
  @RequirePermissions('document:read')
  async forLead(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.DocumentQuery) {
    return { data: (await this.documents.forLead(ctx, id, q)).map(document) };
  }

  @Post('leads/:id/documents')
  @RequirePermissions('document:upload')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'category'],
      properties: {
        file: { type: 'string', format: 'binary' },
        category: { type: 'string' },
        bookingId: { type: 'string' },
        onboardingStepId: { type: 'string' },
        note: { type: 'string' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_CAP, files: 1, fields: 10 } }))
  async upload(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: File | undefined,
    @Body() dto: D.UploadDocumentDto,
  ) {
    return { data: document(await this.documents.upload(ctx, id, file, dto)) };
  }

  @Get('documents/:id')
  @RequirePermissions('document:read')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: document(await this.documents.get(ctx, id)) };
  }

  /** The file itself, always as an attachment, never cached. */
  @Get('documents/:id/content')
  @RequirePermissions('document:read')
  async content(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { doc, stream } = await this.documents.content(ctx, id);
    res.setHeader('Content-Type', doc.contentType);
    res.setHeader('Content-Length', String(doc.sizeBytes));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${doc.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  @Post('documents/:id/verify')
  @HttpCode(200)
  @RequirePermissions('document:verify')
  @ApiHeader({ name: 'If-Match', required: false })
  async verify(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return { data: document(await this.documents.review(ctx, id, 'VERIFIED', undefined, parseIfMatch(ifMatch))) };
  }

  @Post('documents/:id/reject')
  @HttpCode(200)
  @RequirePermissions('document:verify')
  @ApiHeader({ name: 'If-Match', required: false })
  async reject(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.DocumentReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: document(await this.documents.review(ctx, id, 'REJECTED', dto.reason, parseIfMatch(ifMatch))) };
  }

  @Post('documents/:id/archive')
  @HttpCode(200)
  @RequirePermissions('document:verify')
  @ApiHeader({ name: 'If-Match', required: false })
  async archive(
    @Tenant() ctx: TenantContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: D.DocumentReasonDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return { data: document(await this.documents.archive(ctx, id, dto.reason, parseIfMatch(ifMatch))) };
  }
}
