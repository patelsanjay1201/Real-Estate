import { Module } from '@nestjs/common';
import { CampaignBackfillService } from './campaign-backfill.service';
import { CampaignResultsService } from './campaign-results.service';
import { CampaignsController, MarketingController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { MarketingSettingsService } from './marketing-settings.service';

/** Marketing campaigns and attribution (Milestone M1, ADR 0034). */
@Module({
  controllers: [CampaignsController, MarketingController],
  providers: [CampaignsService, CampaignResultsService, MarketingSettingsService, CampaignBackfillService],
  exports: [CampaignBackfillService],
})
export class CampaignsModule {}
