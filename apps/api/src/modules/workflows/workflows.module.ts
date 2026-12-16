import { Module } from '@nestjs/common';
import { WorkflowEngine } from './engine.service';
import { WorkflowsController } from './workflows.controller';
import { WorkflowScheduler } from './workflows.scheduler';
import { WorkflowsService } from './workflows.service';

/** Workflow builder and engine: events start runs of active workflows (ADR 0027). */
@Module({
  controllers: [WorkflowsController],
  providers: [WorkflowsService, WorkflowEngine, WorkflowScheduler],
  exports: [WorkflowEngine],
})
export class WorkflowsModule {}
