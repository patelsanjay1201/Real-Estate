import { Module } from '@nestjs/common';
import { SlaScheduler } from './sla.scheduler';
import { SlaService } from './sla.service';

/** Response SLAs: escalation of leads nobody has called in time. */
@Module({ providers: [SlaService, SlaScheduler], exports: [SlaService] })
export class SlaModule {}
