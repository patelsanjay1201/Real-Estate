import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AuthGuard } from '../access/auth.guard';
import { PermissionsGuard } from '../access/permissions.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SecretBox } from '../../infrastructure/secrets/secret-box';
import { SmsFactory } from '../../infrastructure/sms/sms-sender';
import { MfaService } from './mfa/mfa.service';
import { PasswordResetService } from './password-reset.service';
import { PasswordService } from './password.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: { algorithm: 'HS256', issuer: 'reos-api', audience: 'reos-staff' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'reos-api', audience: 'reos-staff' },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    PasswordResetService,
    MfaService,
    SecretBox,
    SmsFactory,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [AuthService, PasswordService, MfaService],
})
export class AuthModule {}
