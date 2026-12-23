import { Module } from '@nestjs/common';
import { CommissionsService } from './commissions.service';
import { PartnerAuthController, PartnerPortalController } from './partner-portal.controller';
import { PartnerPortalService } from './partner-portal.service';
import { PartnerRegistrationsService } from './partner-registrations.service';
import { PartnerTokens } from './partner-tokens';
import { PartnerGuard } from './partner.guard';
import {
  LeadPartnerController,
  PartnerCommissionsController,
  PartnerRegistrationsController,
  PartnersController,
} from './partners.controller';
import { PartnersService } from './partners.service';

/** Channel partners: the registry, customer registrations with a protection window, commissions and the partner portal (ADR 0039). */
@Module({
  controllers: [
    PartnersController,
    PartnerRegistrationsController,
    LeadPartnerController,
    PartnerCommissionsController,
    PartnerAuthController,
    PartnerPortalController,
  ],
  providers: [PartnersService, PartnerRegistrationsService, CommissionsService, PartnerPortalService, PartnerTokens, PartnerGuard],
})
export class PartnersModule {}
