import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, type RawBodyRequest, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public, RequirePermissions, Tenant } from '../../common/decorators';
import { PageQuery } from '../../common/pagination';
import { piiFor } from '../../common/pii';
import type { TenantContext } from '../../common/tenant-context';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { type CallRow, VoiceService } from './voice.service';

/** A call record. Fields written by the AI are grouped under `ai` and marked as suggestions. */
const call = (c: CallRow, pii: ReturnType<typeof piiFor>) => ({
  id: c.id,
  direction: c.direction,
  outcome: c.outcome,
  customerNumber: pii.phone(c.customerNumber),
  agentNumber: c.agentNumber,
  startedAt: c.startedAt,
  durationSeconds: c.durationSeconds,
  leadId: c.leadId,
  agent: { sourceId: c.source.id, name: c.source.name },
  escalationRequested: c.escalationRequested,
  ai: {
    origin: c.origin,
    summary: c.summary,
    requirements: c.requirements,
    intent: c.intent,
    followUpRecommendation: c.followUpRecommendation,
    nextAction: c.nextAction,
    collected: c.collected,
  },
  transcript: c.transcript,
});

@ApiTags('calls')
@ApiBearerAuth()
@Controller()
export class VoiceController {
  constructor(
    private readonly voice: VoiceService,
    private readonly secrets: SecretBox,
  ) {}

  /** Voice agent calls with the lead's person, newest first. */
  @Get('leads/:id/calls')
  @RequirePermissions('lead:read')
  async list(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) {
    const r = await this.voice.list(ctx, id, q);
    return { ...r, data: r.data.map((c) => call(c, piiFor(ctx))) };
  }

  @Get('voice/status')
  @RequirePermissions('intake:read')
  async status() {
    return {
      data: {
        provider: this.voice.configured ? 'elevenlabs' : 'none',
        secretsConfigured: this.secrets.configured,
        callbackPath: '/api/v1/ingest/voice/elevenlabs',
        lastWebhookAt: await this.voice.lastWebhookAt(),
      },
    };
  }

  /** ElevenLabs Agents post-call webhook (post_call_transcription and call_initiation_failure). */
  @Public()
  @Post('ingest/voice/elevenlabs')
  @HttpCode(200)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers('elevenlabs-signature') signature?: string) {
    return { received: true, ...(await this.voice.receiveWebhook(req.rawBody, signature)) };
  }
}
