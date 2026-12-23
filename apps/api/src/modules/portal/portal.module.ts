import { Module } from '@nestjs/common';
import { StorageFactory } from '../../infrastructure/storage/storage';
import { PortalAccessController, PortalAuthController, PortalController } from './portal.controller';
import { PortalGuard } from './portal.guard';
import { PortalService } from './portal.service';
import { PortalTokens } from './portal-tokens';

/** The customer portal: staff give access, customers sign in with an email code and see their own bookings. */
@Module({
  controllers: [PortalAccessController, PortalAuthController, PortalController],
  providers: [PortalService, PortalTokens, PortalGuard, StorageFactory],
  exports: [PortalTokens, PortalGuard],
})
export class PortalModule {}
