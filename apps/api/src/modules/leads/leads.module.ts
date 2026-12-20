import { Module } from '@nestjs/common';
import { LeadMergeService } from './lead-merge.service';
import { LeadImportController } from './lead-import.controller';
import { LeadImportService } from './lead-import.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { PipelineService } from './pipeline.service';
import { LeadTouchesController, LeadTouchesService } from './lead-touches.controller';
import { TouchBackfillService } from './touch-backfill.service';

@Module({
  controllers: [LeadImportController, LeadsController, LeadTouchesController],
  providers: [LeadsService, PipelineService, LeadImportService, LeadMergeService, LeadTouchesService, TouchBackfillService],
  exports: [PipelineService, LeadsService, TouchBackfillService],
})
export class LeadsModule {}
