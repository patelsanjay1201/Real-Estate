import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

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
