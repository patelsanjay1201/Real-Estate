import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(256) password!: string;
  @ApiPropertyOptional({ description: 'Organization to sign in to; defaults to the first active membership' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationSlug?: string;
}

export class SwitchOrganizationDto {
  @ApiProperty() @IsUUID() organizationId!: string;
}

export class AcceptInvitationDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) token!: string;
  @ApiProperty({ minLength: 12 }) @IsString() @MinLength(12) @MaxLength(256) password!: string;
}

export interface SessionResponse {
  accessToken: string;
  expiresIn: number;
  user: { id: string; email: string; fullName: string };
  organization: { id: string; name: string; slug: string; timezone: string };
}

export class ForgotPasswordDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) token!: string;
  @ApiProperty({ minLength: 12 }) @IsString() @MinLength(12) @MaxLength(256) password!: string;
}

/** A 6-digit authenticator code, or a recovery code such as "k3fz-9q2m-7xwa". */
const CODE = /^\s*(\d{6}|[a-zA-Z0-9]{4}-?[a-zA-Z0-9]{4}-?[a-zA-Z0-9]{4})\s*$/;

export class MfaVerifyDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(2048) mfaToken!: string;
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(CODE, { message: 'code must be a 6-digit code or a recovery code' })
  code!: string;
}

export class MfaCodeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\s*\d{6}\s*$/, { message: 'code must be the 6-digit code from your authenticator app' })
  code!: string;
}

export class MfaSendDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(2048) mfaToken!: string;
  @ApiProperty({ enum: ['email', 'sms'] }) @IsIn(['email', 'sms']) method!: 'email' | 'sms';
}

export class MfaChannelDto {
  @ApiProperty({ enum: ['email', 'sms'] }) @IsIn(['email', 'sms']) method!: 'email' | 'sms';
}

export class MfaSmsSetupDto {
  @ApiProperty({ example: '+919812345678' }) @IsString() @MinLength(6) @MaxLength(25) phone!: string;
}

export class MfaDisableDto {
  @ApiPropertyOptional({ enum: ['totp', 'email', 'sms'], description: 'The method to turn off; all of them when left out' })
  @IsOptional()
  @IsIn(['totp', 'email', 'sms'])
  method?: 'totp' | 'email' | 'sms';
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(256) password!: string;
  @ApiProperty() @IsString() @Matches(CODE, { message: 'code must be a 6-digit code or a recovery code' }) code!: string;
}
