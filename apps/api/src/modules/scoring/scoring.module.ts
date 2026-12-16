import { Module } from '@nestjs/common';
import { ScoringController } from './scoring.controller';
import { ScoringScheduler } from './scoring.scheduler';
import { ScoringService } from './scoring.service';

/** Predictive lead scoring: a booking-likelihood model per organization, retrained on request (ADR 0026). */
@Module({
  controllers: [ScoringController],
  providers: [ScoringService, ScoringScheduler],
  exports: [ScoringService],
})
export class ScoringModule {}
