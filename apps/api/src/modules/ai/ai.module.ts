import { Module } from '@nestjs/common';
import { LlmFactory } from '../../infrastructure/llm/llm';
import { AiController } from './ai.controller';
import { AiSuggestionsService } from './ai-suggestions.service';

/** AI suggestions: lead qualification now; more kinds later. Every suggestion waits for a person. */
@Module({
  controllers: [AiController],
  providers: [AiSuggestionsService, LlmFactory],
})
export class AiModule {}
