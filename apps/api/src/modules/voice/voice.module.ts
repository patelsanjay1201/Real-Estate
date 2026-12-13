import { Module } from '@nestjs/common';
import { IntakeModule } from '../intake/intake.module';
import { VoiceController } from './voice.controller';
import { VoiceService } from './voice.service';

/** The AI voice agent: call records from ElevenLabs Agents. */
@Module({
  imports: [IntakeModule],
  controllers: [VoiceController],
  providers: [VoiceService],
})
export class VoiceModule {}
