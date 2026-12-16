import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { PriceListsService } from './price-lists.service';
import { ProjectsService } from './projects.service';
import { UnitsService } from './units.service';

@Module({
  controllers: [InventoryController],
  providers: [ProjectsService, UnitsService, PriceListsService],
  exports: [UnitsService, ProjectsService],
})
export class InventoryModule {}
