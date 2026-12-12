import { Module } from '@nestjs/common';
import { LeadImportController } from './lead-import.controller';
import { LeadImportService } from './lead-import.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { PipelineService } from './pipeline.service';

@Module({ controllers: [LeadImportController, LeadsController], providers: [LeadsService, PipelineService, LeadImportService] })
export class LeadsModule {}
