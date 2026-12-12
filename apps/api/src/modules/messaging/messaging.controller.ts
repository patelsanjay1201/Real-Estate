import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, type RawBodyRequest, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import * as D from './messaging.dto';
import { blockedMessage, type Conversation, type MessageRow, WhatsAppService } from './whatsapp.service';

const message = (m: MessageRow) => ({
  id: m.id,
  channel: m.channel,
  direction: m.direction,
  type: m.type,
  body: m.body,
  status: m.status,
  error: m.error,
  at: m.at,
  statusAt: m.statusAt,
  leadId: m.leadId,
  sentBy: m.sentBy ? { id: m.sentBy.id, fullName: m.sentBy.user.fullName } : null,
  number: { sourceId: m.source.id, name: m.source.name, displayPhone: m.source.whatsappDisplayPhone },
});

const conversation = (c: Conversation) => ({
  ...c,
  canReply: c.blockedReason === null,
  blockedMessage: c.blockedReason ? blockedMessage(c.blockedReason) : null,
});

@ApiTags('messages')
@ApiBearerAuth()
@Controller()
export class MessagingController {
  constructor(
    private readonly whatsapp: WhatsAppService,
    private readonly secrets: SecretBox,
  ) {}

  /** The person's WhatsApp conversation, newest first, and whether a reply can be sent now. */
  @Get('leads/:id/messages')
  @RequirePermissions('lead:read')
  async list(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: D.MessageQuery) {
    const r = await this.whatsapp.list(ctx, id, q);
    return { ...r.page, data: r.page.data.map(message), conversation: conversation(r.conversation) };
  }

  /** Replies on WhatsApp. Only within 24 hours of the customer's last message (no templates yet). */
  @Post('leads/:id/messages')
  @RequirePermissions('message:send')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async send(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.SendMessageDto) {
    return { data: message(await this.whatsapp.send(ctx, id, dto.text)) };
  }

  @Get('whatsapp/status')
  @RequirePermissions('intake:read')
  async status() {
    return {
      data: {
        provider: this.whatsapp.configured ? 'cloud' : 'none',
        secretsConfigured: this.secrets.configured,
        callbackPath: '/api/v1/ingest/whatsapp',
        lastWebhookAt: await this.whatsapp.lastWebhookAt(),
      },
    };
  }

  /** Meta's webhook check when the callback URL is saved in the Meta app. Answers the challenge as plain text. */
  @Public()
  @Get('ingest/whatsapp')
  verify(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ) {
    res.type('text/plain').send(this.whatsapp.verifyChallenge(mode, token, challenge));
  }

  /** WhatsApp messages and delivery updates, signed with the app secret. */
  @Public()
  @Post('ingest/whatsapp')
  @HttpCode(200)
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature?: string) {
    return { received: true, ...(await this.whatsapp.receiveWebhook(req.rawBody, signature)) };
  }
}
