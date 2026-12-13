import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { AiSuggestionsService, type SuggestionRow } from './ai-suggestions.service';

const suggestion = (s: SuggestionRow) => ({
  id: s.id,
  kind: s.kind,
  status: s.status,
  // AI output: a suggestion until a person accepts it.
  origin: 'AI_SUGGESTED' as const,
  suggestion: s.status === 'INVALID' ? null : s.output,
  error: s.error,
  model: `${s.provider}/${s.model}`,
  requestedBy: { id: s.requestedBy.id, fullName: s.requestedBy.user.fullName },
  decidedBy: s.decidedBy ? { id: s.decidedBy.id, fullName: s.decidedBy.user.fullName } : null,
  decidedAt: s.decidedAt,
  createdAt: s.createdAt,
});

@ApiTags('ai')
@ApiBearerAuth()
@Controller()
export class AiController {
  constructor(private readonly ai: AiSuggestionsService) {}

  @Get('ai/status')
  @RequirePermissions('lead:read')
  status() {
    return { data: { provider: this.ai.llm.provider, model: this.ai.llm.model || null, connected: this.ai.llm.configured } };
  }

  @Get('leads/:id/ai-suggestions')
  @RequirePermissions('lead:read')
  async list(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: (await this.ai.list(ctx, id)).map(suggestion) };
  }

  /** Asks the model to qualify the lead. The answer is stored as a suggestion; the lead does not change. */
  @Post('leads/:id/ai-suggestions/qualification')
  @RequirePermissions('lead:update')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async suggest(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return { data: suggestion(await this.ai.suggestQualification(ctx, id)) };
  }

  @Post('leads/:id/ai-suggestions/:sid/accept')
  @HttpCode(200)
  @RequirePermissions('lead:update')
  async accept(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Param('sid', ParseUUIDPipe) sid: string) {
    return { data: suggestion(await this.ai.decide(ctx, id, sid, true)) };
  }

  @Post('leads/:id/ai-suggestions/:sid/reject')
  @HttpCode(200)
  @RequirePermissions('lead:update')
  async reject(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Param('sid', ParseUUIDPipe) sid: string) {
    return { data: suggestion(await this.ai.decide(ctx, id, sid, false)) };
  }
}
