import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { VisitsController } from './visits.controller';
import { VisitsService } from './visits.service';

/** Site visits: scheduling, rescheduling and the outcome of a customer's visit to a project. */
@Module({
  imports: [LeadsModule],
  controllers: [VisitsController],
  providers: [VisitsService],
})
export class VisitsModule {}
