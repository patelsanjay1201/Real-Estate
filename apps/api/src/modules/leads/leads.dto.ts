import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LeadSource, Qualification, STAGE_REQUIRED_FIELDS } from '@reos/db';
import { PageQuery } from '../../common/pagination';
import { MINOR_UNITS } from '../inventory/money';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToNull = ({ value }: { value: unknown }) => (value === '' ? null : value);

export class ContactInput {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 120) fullName!: string;
  @ApiProperty({ example: '+91 98123 45678', description: 'Any common format; stored as E.164' })
  @IsString()
  @Length(6, 25)
  phone!: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(6, 25) altPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() callOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() whatsappOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() smsOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() dnd?: boolean;
  @ApiPropertyOptional({ description: 'Where consent was given, e.g. "website form, checkbox"' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  consentSource?: string;
}

export class UpdateContactDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 120) fullName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(6, 25) phone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsEmail() @MaxLength(254) email?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Length(6, 25) altPhone?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() callOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() whatsappOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() smsOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailOptIn?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() dnd?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) consentSource?: string;
}

class LeadFields {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() projectId?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() preferredUnitTypeId?: string | null;
  @ApiPropertyOptional({ description: 'Minor units (paise), as a string' })
  @IsOptional()
  @Transform(emptyToNull)
  @Matches(MINOR_UNITS)
  budgetMinMinor?: string | null;
  @ApiPropertyOptional({ description: 'Minor units (paise), as a string' })
  @IsOptional()
  @Transform(emptyToNull)
  @Matches(MINOR_UNITS)
  budgetMaxMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) bedrooms?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) requirements?: string | null;
  @ApiPropertyOptional({ example: '2026-12-20T10:30:00Z' })
  @IsOptional()
  @Transform(emptyToNull)
  @IsISO8601({ strict: true })
  nextFollowUpAt?: string | null;
}

export class CreateLeadDto extends LeadFields {
  @ApiProperty({ type: ContactInput }) @ValidateNested() @Type(() => ContactInput) contact!: ContactInput;
  @ApiProperty({ enum: LeadSource }) @IsEnum(LeadSource) source!: LeadSource;
  @ApiPropertyOptional({ description: 'e.g. portal listing id, referrer name' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sourceDetail?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) campaign?: string;
  @ApiPropertyOptional({ description: 'The campaign record this inquiry came from (ADR 0034); its name fills campaign when that is empty' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
  @ApiPropertyOptional({ description: 'Defaults to the person entering the lead' }) @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({
    enum: ['RULES'],
    description: 'RULES: the lead assignment rules choose the owner (the person entering it if no rule matches). Not with ownerId.',
  })
  @IsOptional()
  @IsIn(['RULES'])
  assignment?: 'RULES';
}

export class UpdateLeadDto extends LeadFields {
  @ApiPropertyOptional({ enum: Qualification }) @IsOptional() @IsEnum(Qualification) qualification?: Qualification;
  @ApiPropertyOptional({ minimum: 0, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) score?: number | null;
}

export class LeadQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) stage?: string;
  @ApiPropertyOptional({ description: 'Member id, or "me", or "none"' }) @IsOptional() @IsString() @MaxLength(40) owner?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional({ enum: LeadSource }) @IsOptional() @IsEnum(LeadSource) source?: LeadSource;
  @ApiPropertyOptional({ enum: Qualification }) @IsOptional() @IsEnum(Qualification) qualification?: Qualification;
  @ApiPropertyOptional({ enum: ['open', 'won', 'lost', 'all'], default: 'open' })
  @IsOptional()
  @IsIn(['open', 'won', 'lost', 'all'])
  status?: 'open' | 'won' | 'lost' | 'all';
  @ApiPropertyOptional({ description: 'Only leads whose follow-up is due now or overdue' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  followUpDue?: boolean;
  @ApiPropertyOptional({ description: 'Only open leads whose first-response deadline has passed with no call yet' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  responseOverdue?: boolean;
  @ApiPropertyOptional({ description: 'Name, phone or email contains' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class BoardQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional({ description: 'Member id, or "me"' }) @IsOptional() @IsString() @MaxLength(40) owner?: string;
  @ApiPropertyOptional({ default: 25, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) perStage = 25;
}

export class MoveStageDto {
  @ApiProperty({ example: 'contacted' }) @IsString() @Length(1, 60) stage!: string;
  @ApiPropertyOptional({ description: 'Required when closing a lead as lost' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  lostReason?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class MergeLeadDto {
  @ApiProperty({ description: 'The lead to merge into this one' }) @IsUUID() otherLeadId!: string;
  @ApiPropertyOptional({
    description: 'Who owns the merged lead: the owner of either lead. Defaults to the owner of the lead that came in first.',
  })
  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class AssignLeadDto {
  @ApiProperty() @IsUUID() ownerId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export const CALL_OUTCOMES = [
  'CONNECTED',
  'NO_ANSWER',
  'BUSY',
  'SWITCHED_OFF',
  'WRONG_NUMBER',
  'CALLBACK_REQUESTED',
  'NOT_INTERESTED',
] as const;

export class LogActivityDto {
  @ApiProperty({ enum: ['NOTE', 'CALL_LOGGED'] }) @IsIn(['NOTE', 'CALL_LOGGED']) type!: 'NOTE' | 'CALL_LOGGED';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) body?: string;
  @ApiPropertyOptional({ enum: CALL_OUTCOMES }) @IsOptional() @IsIn(CALL_OUTCOMES) outcome?: (typeof CALL_OUTCOMES)[number];
  @ApiPropertyOptional({ enum: ['INBOUND', 'OUTBOUND'] }) @IsOptional() @IsIn(['INBOUND', 'OUTBOUND']) direction?: 'INBOUND' | 'OUTBOUND';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(86400) durationSeconds?: number;
  @ApiPropertyOptional({ description: 'Set the next follow-up at the same time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  nextFollowUpAt?: string;
}

export class UpdateStageDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 60) name?: string;
  @ApiPropertyOptional({ enum: STAGE_REQUIRED_FIELDS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STAGE_REQUIRED_FIELDS.length)
  @IsIn(STAGE_REQUIRED_FIELDS, { each: true })
  requiredFields?: string[];
  @ApiPropertyOptional({ description: 'Keys of stages a lead may move to from this one', isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  next?: string[];
}

/** Timeline entries that are contact with the customer: notes, calls (by people or the voice agent) and messages. */
export const CONVERSATION_TYPES = ['NOTE', 'CALL_LOGGED', 'AI_CALL', 'MESSAGE_RECEIVED', 'MESSAGE_SENT', 'SITE_VISIT_COMPLETED'] as const;

export class ActivityQuery extends PageQuery {
  @ApiPropertyOptional({
    enum: ['conversation', 'changes'],
    description: 'conversation: notes, calls and messages only; changes: everything else (stage, owner, details...)',
  })
  @IsOptional()
  @IsIn(['conversation', 'changes'])
  kind?: 'conversation' | 'changes';
}
