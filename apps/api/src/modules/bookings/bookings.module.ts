import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LeadsModule } from '../leads/leads.module';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';

/** Bookings: a unit reserved for a lead at an agreed price, confirmed and cancelled with a second person's approval. */
@Module({
  imports: [InventoryModule, LeadsModule],
  controllers: [BookingsController],
  providers: [BookingsService],
})
export class BookingsModule {}
