import { Global, Module } from '@nestjs/common';
import { ApprovalLimits } from './approval-limits';
import { ApprovalRulesController } from './approvals.controller';
import { ApprovalRulesService } from './approvals.service';

/** Approval limits by role (ADR 0032). ApprovalLimits is used by every module whose requests need them. */
@Global()
@Module({ controllers: [ApprovalRulesController], providers: [ApprovalRulesService, ApprovalLimits], exports: [ApprovalLimits] })
export class ApprovalsModule {}
