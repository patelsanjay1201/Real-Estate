import { Module } from '@nestjs/common';
import { BudgetAlertsService } from './budget-alerts.service';
import { BudgetSettingsService } from './budget-settings.service';
import { BudgetSettingsController, BudgetsController, CampaignBudgetsController } from './budgets.controller';
import { BudgetsScheduler } from './budgets.scheduler';
import { BudgetsService } from './budgets.service';
import { SpendService } from './spend.service';

/** Campaign budgets with approval limits, daily spend and alerts (Milestone M3, ADR 0036). */
@Module({
  controllers: [CampaignBudgetsController, BudgetsController, BudgetSettingsController],
  providers: [BudgetsService, SpendService, BudgetAlertsService, BudgetSettingsService, BudgetsScheduler],
})
export class BudgetsModule {}
