import { Module } from '@nestjs/common';
import { MalwareScannerFactory } from '../../infrastructure/malware/malware-scanner';
import { MetaGraph } from '../../infrastructure/meta/meta-graph';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { StorageFactory } from '../../infrastructure/storage/storage';
import { MediaService } from './media.service';
import { FestivalsController, MediaController, SocialController } from './social.controller';
import { SocialScheduler } from './social.scheduler';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPostsService } from './social-posts.service';
import { SocialPublisherService } from './social-publisher.service';
import { SocialSettingsService } from './social-settings.service';

/** Social accounts, the media library and scheduled Facebook and Instagram posts (Milestone M2, ADR 0035). */
@Module({
  controllers: [SocialController, FestivalsController, MediaController],
  providers: [
    SocialAccountsService,
    SocialPostsService,
    SocialPublisherService,
    SocialSettingsService,
    SocialScheduler,
    MediaService,
    MetaGraph,
    SecretBox,
    StorageFactory,
    MalwareScannerFactory,
  ],
})
export class SocialModule {}
