import { Module } from '@nestjs/common';
import { LlmFactory } from '../../infrastructure/llm/llm';
import { AnalyticsModule } from '../analytics/analytics.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LeadsModule } from '../leads/leads.module';
import { TasksModule } from '../tasks/tasks.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantTools } from './tools';

/** The AI business assistant: questions answered only through read-only, permission-checked tools (ADR 0025). */
@Module({
  imports: [LeadsModule, TasksModule, InventoryModule, AnalyticsModule],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantTools, LlmFactory],
})
export class AssistantModule {}
