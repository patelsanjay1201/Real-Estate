import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { MalwareScannerFactory } from '../../infrastructure/malware/malware-scanner';
import { MetaGraph } from '../../infrastructure/meta/meta-graph';
import { SimulatedSocialGraph } from '../../infrastructure/meta/simulated-social-graph';
import { SocialGraph } from '../../infrastructure/meta/social-graph';
import { REDIS } from '../../infrastructure/redis/redis.module';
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
    {
      // SOCIAL_PROVIDER picks the adapter (ADR 0035, 0038): simulator stays inside the server; anything else is the real Graph API.
      provide: SocialGraph,
      inject: [ConfigService, MetaGraph, REDIS],
      useFactory: (config: ConfigService, meta: MetaGraph, redis: Redis) =>
        config.get<string>('SOCIAL_PROVIDER') === 'simulator' ? new SimulatedSocialGraph(redis) : meta,
    },
    SecretBox,
    StorageFactory,
    MalwareScannerFactory,
  ],
})
export class SocialModule {}
