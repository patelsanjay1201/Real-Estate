import { Module } from '@nestjs/common';
import { LeadMergeService } from './lead-merge.service';
import { LeadImportController } from './lead-import.controller';
import { LeadImportService } from './lead-import.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { PipelineService } from './pipeline.service';

@Module({
  controllers: [LeadImportController, LeadsController],
  providers: [LeadsService, PipelineService, LeadImportService, LeadMergeService],
  exports: [PipelineService, LeadsService],
})
export class LeadsModule {}
