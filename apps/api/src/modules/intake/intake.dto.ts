import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IntakeKind, LeadSource } from '@reos/db';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trimEach = ({ value }: { value: unknown }): unknown =>
  Array.isArray(value) ? (value as unknown[]).map((v) => (typeof v === 'string' ? v.trim() : v)) : value;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : value;
const emptyToUndefined = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' ? undefined : v;
};

/** Channels a lead source can tag its leads with. Walk-ins, manual entry and imports are entered other ways. */
export const INTAKE_CHANNELS: LeadSource[] = [
  'WEBSITE',
  'LANDING_PAGE',
  'GOOGLE_ADS',
  'META_ADS',
  'FACEBOOK',
  'INSTAGRAM',
  'PORTAL_99ACRES',
  'PORTAL_MAGICBRICKS',
  'PORTAL_HOUSING',
  'PORTAL_NOBROKER',
  'EMAIL',
  'WHATSAPP',
  'VOICE_AGENT',
  'INCOMING_CALL',
  'REFERRAL',
  'CHANNEL_PARTNER',
];

/** Scheme, host and optional port: https://www.example.com or http://localhost:8080. No path. */
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/?$/i;
/** A full email address, or @ and a domain. */
const SENDER = /^(?:[a-z0-9._%+-]+)?@[a-z0-9.-]+\.[a-z]{2,}$/i;
/** An absolute http(s) URL. */
const URL_RE = /^https?:\/\/[^\s]+$/i;

export class CreateIntakeSourceDto {
  @ApiProperty({ example: 'Riverside Heights landing page' }) @Transform(trim) @IsString() @Length(1, 120) name!: string;
  @ApiProperty({ enum: IntakeKind }) @IsEnum(IntakeKind) kind!: IntakeKind;
  @ApiProperty({ enum: INTAKE_CHANNELS }) @IsIn(INTAKE_CHANNELS) channel!: LeadSource;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) campaign?: string;
  @ApiPropertyOptional({ description: 'The campaign record its leads belong to, unless an ad id or UTM tag says otherwise' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
  @ApiPropertyOptional({ description: 'Who new leads go to; leave empty for unassigned' }) @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ type: [String], example: ['https://www.example.com'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ORIGIN, { each: true, message: 'Each allowed origin must look like https://www.example.com (no path)' })
  allowedOrigins?: string[];
  @ApiPropertyOptional({
    type: [String],
    example: ['@99acres.com', 'alerts@example.com'],
    description: 'Email sources: who may send alerts; empty allows any sender',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Transform(trimEach)
  @Matches(SENDER, { each: true, message: 'Each allowed sender must be an email address or @domain, like @99acres.com' })
  allowedSenders?: string[];
  @ApiPropertyOptional({ example: '104857600000001', description: 'Meta lead ads: the Facebook Page id' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\d{1,30}$/, { message: 'metaPageId must be the numeric Facebook Page id' })
  metaPageId?: string;
  @ApiPropertyOptional({ type: [String], description: 'Meta lead ads: only these lead form ids; empty takes every form' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Transform(trimEach)
  @Matches(/^\d{1,30}$/, { each: true, message: 'Each lead form id must be numeric' })
  metaFormIds?: string[];
  @ApiPropertyOptional({ description: 'Meta lead ads: a long-lived Page access token. Write-only: stored encrypted, never returned' })
  @IsOptional()
  @IsString()
  @Length(20, 1000)
  @Matches(/^\S+$/, { message: 'The Page token cannot contain spaces' })
  metaPageToken?: string;
  @ApiPropertyOptional({ example: '106540352242922', description: 'WhatsApp: the Cloud API phone number id (not the phone number)' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\d{1,30}$/, { message: 'whatsappPhoneNumberId must be the numeric phone number id from WhatsApp Manager' })
  whatsappPhoneNumberId?: string;
  @ApiPropertyOptional({ example: '+91 98200 00000', description: 'WhatsApp: the number as customers see it' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\+?[0-9 ()-]{6,24}$/, { message: 'whatsappDisplayPhone must be a phone number' })
  whatsappDisplayPhone?: string;
  @ApiPropertyOptional({
    description: 'WhatsApp: an access token with whatsapp_business_messaging. Write-only: stored encrypted, never returned',
  })
  @IsOptional()
  @IsString()
  @Length(20, 1000)
  @Matches(/^\S+$/, { message: 'The WhatsApp token cannot contain spaces' })
  whatsappToken?: string;
  @ApiPropertyOptional({ example: 'agent_7101k5abcd', description: 'Voice agent: the ElevenLabs agent id' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^[A-Za-z0-9_-]{1,100}$/, { message: 'voiceAgentId must be the agent id from ElevenLabs' })
  voiceAgentId?: string;
  @ApiPropertyOptional({
    description: "Voice agent: the ElevenLabs workspace's webhook secret. Write-only: stored encrypted, never returned",
  })
  @IsOptional()
  @IsString()
  @Length(16, 500)
  @Matches(/^\S+$/, { message: 'The webhook secret cannot contain spaces' })
  voiceWebhookSecret?: string;
  @ApiPropertyOptional({ example: 'https://www.example.com/thank-you' })
  @IsOptional()
  @Matches(URL_RE, { message: 'redirectUrl must be a full http(s) address' })
  @MaxLength(500)
  redirectUrl?: string;
}

export class UpdateIntakeSourceDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 120) name?: string;
  @ApiPropertyOptional({ enum: INTAKE_CHANNELS }) @IsOptional() @IsIn(INTAKE_CHANNELS) channel?: LeadSource;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() projectId?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  campaign?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() campaignId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() ownerId?: string | null;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ORIGIN, { each: true, message: 'Each allowed origin must look like https://www.example.com (no path)' })
  allowedOrigins?: string[];
  @ApiPropertyOptional({
    type: [String],
    example: ['@99acres.com', 'alerts@example.com'],
    description: 'Email sources: who may send alerts; empty allows any sender',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Transform(trimEach)
  @Matches(SENDER, { each: true, message: 'Each allowed sender must be an email address or @domain, like @99acres.com' })
  allowedSenders?: string[];
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(URL_RE, { message: 'redirectUrl must be a full http(s) address' })
  @MaxLength(500)
  redirectUrl?: string | null;
  @ApiPropertyOptional({ example: '104857600000001', description: 'Meta lead ads: the Facebook Page id' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\d{1,30}$/, { message: 'metaPageId must be the numeric Facebook Page id' })
  metaPageId?: string;
  @ApiPropertyOptional({ type: [String], description: 'Meta lead ads: only these lead form ids; empty takes every form' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Transform(trimEach)
  @Matches(/^\d{1,30}$/, { each: true, message: 'Each lead form id must be numeric' })
  metaFormIds?: string[];
  @ApiPropertyOptional({ description: 'Meta lead ads: a long-lived Page access token. Write-only: stored encrypted, never returned' })
  @IsOptional()
  @IsString()
  @Length(20, 1000)
  @Matches(/^\S+$/, { message: 'The Page token cannot contain spaces' })
  metaPageToken?: string;
  @ApiPropertyOptional({ example: '106540352242922', description: 'WhatsApp: the Cloud API phone number id (not the phone number)' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\d{1,30}$/, { message: 'whatsappPhoneNumberId must be the numeric phone number id from WhatsApp Manager' })
  whatsappPhoneNumberId?: string;
  @ApiPropertyOptional({ example: '+91 98200 00000', description: 'WhatsApp: the number as customers see it' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\+?[0-9 ()-]{6,24}$/, { message: 'whatsappDisplayPhone must be a phone number' })
  whatsappDisplayPhone?: string;
  @ApiPropertyOptional({
    description: 'WhatsApp: an access token with whatsapp_business_messaging. Write-only: stored encrypted, never returned',
  })
  @IsOptional()
  @IsString()
  @Length(20, 1000)
  @Matches(/^\S+$/, { message: 'The WhatsApp token cannot contain spaces' })
  whatsappToken?: string;
  @ApiPropertyOptional({ example: 'agent_7101k5abcd', description: 'Voice agent: the ElevenLabs agent id' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^[A-Za-z0-9_-]{1,100}$/, { message: 'voiceAgentId must be the agent id from ElevenLabs' })
  voiceAgentId?: string;
  @ApiPropertyOptional({
    description: "Voice agent: the ElevenLabs workspace's webhook secret. Write-only: stored encrypted, never returned",
  })
  @IsOptional()
  @IsString()
  @Length(16, 500)
  @Matches(/^\S+$/, { message: 'The webhook secret cannot contain spaces' })
  voiceWebhookSecret?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class IntakeQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['CREATED', 'REPEAT', 'REJECTED', 'SPAM', 'TEST'] })
  @IsOptional()
  @IsIn(['CREATED', 'REPEAT', 'REJECTED', 'SPAM', 'TEST'])
  status?: string;
}

const truthy = ({ value }: { value: unknown }) =>
  value === true || (typeof value === 'string' && ['on', 'true', '1', 'yes'].includes(value.trim().toLowerCase()));

/**
 * What a website form or partner system may send. Field names suit plain HTML forms.
 * Unknown fields are dropped, not rejected, because forms often carry extra inputs.
 */
export class CaptureDto {
  @Transform(trim) @IsString() @Length(1, 120) name!: string;
  @Transform(trim) @IsString() @Length(6, 32) phone!: string;
  @IsOptional() @Transform(emptyToUndefined) @IsEmail() @MaxLength(254) email?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(2000) message?: string;
  /** The visitor ticked "I agree to be contacted on WhatsApp, SMS and email". */
  @IsOptional() @Transform(truthy) @IsBoolean() consent?: boolean;
  /** The sender's own id for this submission. Sending it again does not make a second lead. */
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) external_id?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) utm_source?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) utm_medium?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) utm_campaign?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) utm_content?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(120) utm_term?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) page_url?: string;
  /** Hidden honeypot: people leave it empty, bots fill it in. */
  @IsOptional() @IsString() @MaxLength(500) website?: string;
  @IsOptional() @IsString() @MaxLength(4096) 'cf-turnstile-response'?: string;
}

export class MetaEventQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['PENDING', 'DONE', 'IGNORED', 'FAILED'] })
  @IsOptional()
  @IsIn(['PENDING', 'DONE', 'IGNORED', 'FAILED'])
  status?: string;
}
