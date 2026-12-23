import { Module } from '@nestjs/common';
import { MalwareScannerFactory } from '../../infrastructure/malware/malware-scanner';
import { StorageFactory } from '../../infrastructure/storage/storage';
import { PortalModule } from '../portal/portal.module';
import { PortalTicketsController } from './portal-tickets.controller';
import { PortalTicketsService } from './portal-tickets.service';
import { TicketFilesService } from './ticket-files.service';
import { TicketFlow } from './ticket-flow.service';
import { TicketJobsService } from './ticket-jobs.service';
import { TicketSettingsService } from './ticket-settings.service';
import { LeadTicketsController, TicketsController } from './tickets.controller';
import { TicketsScheduler } from './tickets.scheduler';
import { TicketsService } from './tickets.service';

/** Customer support tickets: the staff queue, the customer's side in the portal, deadlines and routing (ADR 0040). */
@Module({
  imports: [PortalModule],
  controllers: [TicketsController, LeadTicketsController, PortalTicketsController],
  providers: [
    TicketsService,
    PortalTicketsService,
    TicketFlow,
    TicketFilesService,
    TicketSettingsService,
    TicketJobsService,
    TicketsScheduler,
    StorageFactory,
    MalwareScannerFactory,
  ],
})
export class TicketsModule {}
