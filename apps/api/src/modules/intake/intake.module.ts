import { Module } from '@nestjs/common';
import { CaptchaFactory } from './captcha';
import { CaptureService } from './capture.service';
import { CaptureController, IntakeSourcesController } from './intake.controller';
import { IntakeSourcesService } from './intake-sources.service';

/** Lead capture: lead sources with keys, the public intake endpoint and the intake log. */
@Module({
  controllers: [IntakeSourcesController, CaptureController],
  providers: [IntakeSourcesService, CaptureService, CaptchaFactory],
})
export class IntakeModule {}
