import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { AskDto, ConversationQuery } from './assistant.dto';
import { AssistantService, type MessageRow } from './assistant.service';

type ConversationRow = { id: string; title: string; createdAt: Date; updatedAt: Date };

const conversation = (c: ConversationRow) => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt });
const message = (m: MessageRow) => ({
  id: m.id,
  role: m.role,
  content: m.content,
  status: m.status,
  // Answers are always marked as AI output; the tool calls show what they were based on.
  origin: m.role === 'ASSISTANT' ? 'AI_GENERATED' : 'HUMAN',
  toolCalls: m.toolCalls,
  unverified: m.unverified,
  model: m.provider ? `${m.provider}/${m.model}` : null,
  createdAt: m.createdAt,
});

@ApiTags('assistant')
@ApiBearerAuth()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  /** Whether a model is connected, and which tools this member's permissions allow. */
  @Get('status')
  @RequirePermissions('assistant:use')
  status(@Tenant() ctx: TenantContext) {
    return { data: this.assistant.status(ctx) };
  }

  /** The member's own conversations, newest first. */
  @Get('conversations')
  @RequirePermissions('assistant:use')
  async list(@Tenant() ctx: TenantContext, @Query() q: ConversationQuery) {
    const page = await this.assistant.list(ctx, q);
    return { data: page.data.map(conversation), page: page.page };
  }

  @Get('conversations/:id')
  @RequirePermissions('assistant:use')
  async get(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.assistant.get(ctx, id);
    return { data: { ...conversation(r.conversation), messages: r.messages.map(message) } };
  }

  /** Ask a question in a new conversation. */
  @Post('conversations')
  @RequirePermissions('assistant:use')
  async start(@Tenant() ctx: TenantContext, @Body() dto: AskDto) {
    const r = await this.assistant.ask(ctx, null, dto.question);
    return { data: { ...conversation(r.conversation), messages: r.messages.map(message) } };
  }

  /** Ask a follow-up question in one of the member's conversations. */
  @Post('conversations/:id/messages')
  @RequirePermissions('assistant:use')
  async followUp(@Tenant() ctx: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AskDto) {
    const r = await this.assistant.ask(ctx, id, dto.question);
    return { data: { ...conversation(r.conversation), messages: r.messages.map(message) } };
  }
}
