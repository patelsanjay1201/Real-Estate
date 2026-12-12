import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProvisioningService } from './provisioning.service';

@Module({ imports: [AuthModule], providers: [ProvisioningService], exports: [ProvisioningService] })
export class PlatformModule {}
