import { Module } from '@nestjs/common';
import { InboundMailboxFactory } from '../../infrastructure/inbound-mail/inbound-mailbox';
import { CaptchaFactory } from './captcha';
import { CaptureService } from './capture.service';
import { EmailInboxService } from './email/email-inbox.service';
import { EmailIntakeService } from './email/email-intake.service';
import { GoogleLeadFormService } from './google/google-lead-form.service';
import { CaptureController, IntakeSourcesController } from './intake.controller';
import { IntakeSourcesService } from './intake-sources.service';

/** Lead capture: lead sources with keys, the public intake endpoint, lead-alert emails and the intake log. */
@Module({
  controllers: [IntakeSourcesController, CaptureController],
  providers: [
    IntakeSourcesService,
    CaptureService,
    CaptchaFactory,
    EmailIntakeService,
    EmailInboxService,
    InboundMailboxFactory,
    GoogleLeadFormService,
  ],
})
export class IntakeModule {}
