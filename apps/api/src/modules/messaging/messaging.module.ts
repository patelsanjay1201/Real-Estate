import { Module } from '@nestjs/common';
import { IntakeModule } from '../intake/intake.module';
import { MessagingController } from './messaging.controller';
import { WhatsAppService } from './whatsapp.service';

/** Conversations with customers: WhatsApp now; other channels later. */
@Module({
  imports: [IntakeModule],
  controllers: [MessagingController],
  providers: [WhatsAppService],
})
export class MessagingModule {}
