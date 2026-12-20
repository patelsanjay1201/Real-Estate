import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AdPlatform, CampaignStatus, CampaignType, ExternalRefLevel } from '@reos/db';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { MATCH_STEPS } from './campaign-match';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToNull = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' ? null : v;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const KEY = /^[a-z0-9_]{2,40}$/;

class CampaignFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() projectId?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'lead_generation', description: 'Key of an active campaign objective' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(KEY, { message: 'objective must be an objective key' })
  objective?: string | null;
  @ApiPropertyOptional({ enum: CampaignType }) @IsOptional() @IsEnum(CampaignType) type?: CampaignType;
  @ApiPropertyOptional({ nullable: true, description: 'Defaults to the person creating the campaign' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  ownerId?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-12-01' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, { message: 'startDate must be a date like 2026-12-01' })
  @IsISO8601({ strict: true })
  startDate?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-12-31' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, { message: 'endDate must be a date like 2026-12-31' })
  @IsISO8601({ strict: true })
  endDate?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Pune west, 10 km around the site' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  targetLocation?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Families looking for a 2 or 3 BHK' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  targetAudience?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'https://www.example.com/skyvilla' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @Matches(URL_RE, { message: 'landingPage must be a full http(s) address' })
  @MaxLength(1000)
  landingPage?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'facebook' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(1, 100)
  utmSource?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'paid_social' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Length(1, 100)
  utmMedium?: string | null;
}

export class CreateCampaignDto extends CampaignFields {
  @ApiProperty() @IsUUID() companyId!: string;
  @ApiProperty({ example: 'Diwali Skyvilla launch' }) @Transform(trim) @IsString() @Length(1, 200) name!: string;
  @ApiPropertyOptional({
    example: 'DIWALI-SKYVILLA',
    description: 'Letters, digits and dashes; also the utm_campaign tag. Made from the name when left out',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 40)
  code?: string;
  @ApiProperty({ example: 'meta_ads', description: 'Key of an active campaign channel' })
  @Matches(KEY, { message: 'channel must be a channel key' })
  channel!: string;
}

export class UpdateCampaignDto extends CampaignFields {
  @ApiPropertyOptional({ description: 'Only while the campaign is a draft' }) @IsOptional() @IsUUID() companyId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 200) name?: string;
  @ApiPropertyOptional({ description: 'Only while the campaign is a draft, because links already use it' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(2, 40)
  code?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(KEY, { message: 'channel must be a channel key' }) channel?: string;
  @ApiPropertyOptional({ enum: CampaignStatus, description: 'Archive with POST /campaigns/{id}/archive' })
  @IsOptional()
  @IsEnum(CampaignStatus)
  status?: CampaignStatus;
}

export class CampaignQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CampaignStatus }) @IsOptional() @IsEnum(CampaignStatus) status?: CampaignStatus;
  @ApiPropertyOptional() @IsOptional() @Matches(KEY) channel?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() companyId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ description: 'Campaigns running on or after this day' })
  @IsOptional()
  @Matches(DATE)
  @IsISO8601({ strict: true })
  from?: string;
  @ApiPropertyOptional({ description: 'Campaigns running on or before this day' })
  @IsOptional()
  @Matches(DATE)
  @IsISO8601({ strict: true })
  to?: string;
  @ApiPropertyOptional({ description: 'Part of the name or code' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ description: 'true: include archived campaigns (left out by default unless status=ARCHIVED)' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeArchived?: boolean;
}

export class CampaignOptionsQuery {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
}

export class CreateExternalRefDto {
  @ApiProperty({ enum: AdPlatform }) @IsEnum(AdPlatform) platform!: AdPlatform;
  @ApiProperty({ enum: ExternalRefLevel }) @IsEnum(ExternalRefLevel) level!: ExternalRefLevel;
  @ApiProperty({ example: '120211234567890123', description: 'The id as Ads Manager shows it' })
  @Transform(trim)
  @Matches(/^[A-Za-z0-9_.:-]{1,100}$/, { message: 'externalId must be the id as the ad platform shows it (letters, digits, - _ . :)' })
  externalId!: string;
  @ApiPropertyOptional({ example: 'Carousel ad, 2 BHK' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  label?: string | null;
}

export const MODELS = ['first', 'last', 'assisted'] as const;
export type AttributionModel = (typeof MODELS)[number];

export class ResultsQuery {
  @ApiPropertyOptional({ enum: MODELS, default: 'first' }) @IsOptional() @IsIn(MODELS) model: AttributionModel = 'first';
}

export class CampaignLeadsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: MODELS, default: 'assisted' }) @IsOptional() @IsIn(MODELS) model: AttributionModel = 'assisted';
}

export class MarketingSettingsDto {
  @ApiProperty({ enum: MATCH_STEPS, isArray: true, example: MATCH_STEPS })
  @IsArray()
  @ArrayMinSize(4)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsIn(MATCH_STEPS, { each: true })
  attributionOrder!: (typeof MATCH_STEPS)[number][];
  @ApiProperty({ description: 'Let a campaign name alone (for example a CSV column) find a campaign' }) @IsBoolean() nameMatching!: boolean;
}

export class ListItemDto {
  @ApiProperty({ example: 'radio' }) @Matches(KEY, { message: 'key must be 2 to 40 lower case letters, digits or _' }) key!: string;
  @ApiProperty({ example: 'Radio' }) @Transform(trim) @IsString() @Length(1, 80) label!: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() active?: boolean;
}

export class ListDto {
  @ApiProperty({ type: [ListItemDto], description: 'The whole list in order; entries left out are switched off, never deleted' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ListItemDto)
  items!: ListItemDto[];
}
