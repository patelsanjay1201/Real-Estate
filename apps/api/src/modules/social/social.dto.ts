import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ComplianceRuleKind, SocialApprovalMode, SocialPlatform, SocialPostStatus } from '@reos/db';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToNull = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' ? null : v;
};
const blankToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_ID = /^\d{1,40}$/;

// ─── Accounts ───────────────────────────────────────────────────────────────

export class FacebookCallbackDto {
  @ApiProperty({ description: 'The code Facebook Login sent back' }) @IsString() @Length(1, 2000) code!: string;
  @ApiProperty({ description: 'The state value from /start, sent back by Facebook' }) @IsString() @Length(1, 500) state!: string;
}

export class ChosenAccountDto {
  @ApiProperty({ enum: SocialPlatform }) @IsEnum(SocialPlatform) platform!: SocialPlatform;
  @ApiProperty() @IsString() @Matches(NUMERIC_ID) externalId!: string;
}

/** Either the Pages and accounts chosen after Facebook Login, or a pasted Page token (for testing). */
export class ConnectAccountsDto {
  @ApiPropertyOptional({ description: 'From the Facebook Login callback' })
  @ValidateIf((o: ConnectAccountsDto) => o.pageToken === undefined)
  @IsUUID()
  selectionId?: string;

  @ApiPropertyOptional({ type: [ChosenAccountDto] })
  @ValidateIf((o: ConnectAccountsDto) => o.selectionId !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ChosenAccountDto)
  accounts?: ChosenAccountDto[];

  @ApiPropertyOptional({ description: 'A Page access token pasted by an admin; never shown again' })
  @ValidateIf((o: ConnectAccountsDto) => o.selectionId === undefined)
  @IsString()
  @Length(20, 1000)
  @Matches(/^\S+$/)
  pageToken?: string;

  @ApiPropertyOptional({ description: "With a pasted token: also connect the Page's linked Instagram account" })
  @IsOptional()
  @IsBoolean()
  includeInstagram?: boolean;
}

export class AccountAccessDto {
  @ApiProperty({ type: [String], description: 'Projects the account serves; empty for every project' })
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  projectIds!: string[];

  @ApiProperty({ type: [String], description: 'Members who may post to it; empty for anyone with social:publish' })
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  posterIds!: string[];
}

// ─── Media ──────────────────────────────────────────────────────────────────

class MediaFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsUUID() projectId?:
    string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsUUID() campaignId?:
    string | null;
  @ApiPropertyOptional({ nullable: true, description: 'For example elevation, interior, amenity, festival' })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(/^[\p{L}\p{N} _-]{1,60}$/u)
  category?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  rightsOwner?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  licence?: string | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  consentNote?: string | null;
}

/** Fields sent with the file in a multipart form. */
export class UploadMediaDto extends MediaFields {}

export class UpdateMediaDto extends MediaFields {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() archived?: boolean;
}

export class MediaQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() campaignId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(60) category?: string;
  @ApiPropertyOptional({ description: 'Include archived images' }) @IsOptional() @IsIn(['yes']) archived?: 'yes';
}

export class MediaFileQuery {
  @ApiPropertyOptional({ enum: ['original', 'jpeg'] }) @IsOptional() @IsIn(['original', 'jpeg']) variant?: 'original' | 'jpeg';
}

// ─── Posts ──────────────────────────────────────────────────────────────────

class PostFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() projectId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() campaignId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() festivalId?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 5000 })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(5000)
  captionFacebook?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 2200 })
  @IsOptional()
  @Transform(emptyToNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2200)
  captionInstagram?: string | null;
  @ApiPropertyOptional({ type: [String], description: 'With or without #' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Matches(/^#?[\p{L}\p{N}_]{1,100}$/u, { each: true })
  hashtags?: string[];
}

export class CreatePostDto extends PostFields {
  @ApiProperty({ maxLength: 5000 }) @Transform(trim) @IsString() @Length(1, 5000) caption!: string;
  @ApiProperty({ type: [String], description: 'Media library images, in order (1 to 10)' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  mediaIds!: string[];
  @ApiProperty({ type: [String], description: 'Connected accounts to publish to' })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  accountIds!: string[];
  @ApiProperty({ description: 'When to publish, as an ISO 8601 time with offset (stored in UTC)' })
  @IsISO8601({ strict: true })
  scheduledAt!: string;
}

export class UpdatePostDto extends PostFields {
  @ApiPropertyOptional({ maxLength: 5000 }) @IsOptional() @Transform(trim) @IsString() @Length(1, 5000) caption?: string;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  mediaIds?: string[];
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  accountIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) scheduledAt?: string;
}

export class PostQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Scheduled at or after (ISO 8601)' }) @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional({ description: 'Scheduled before (ISO 8601)' }) @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @ApiPropertyOptional({ enum: SocialPostStatus }) @IsOptional() @IsEnum(SocialPostStatus) status?: SocialPostStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() campaignId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() accountId?: string;
  @ApiPropertyOptional({ description: 'Only posts waiting for this member to decide' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  waitingForMe?: boolean;
}

export class DecisionDto {
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
}

export class SendBackDto {
  @ApiProperty({ minLength: 3, maxLength: 1000 }) @Transform(trim) @IsString() @Length(3, 1000) reason!: string;
}

export class MarkPublishedDto {
  @ApiProperty({ description: 'The link to the post made by hand in the Meta app' })
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  @Matches(/^https:\/\/(www\.|m\.|business\.)?(facebook\.com|fb\.com|instagram\.com)\/\S+$/i, {
    message: 'Give the https link to the post on facebook.com or instagram.com',
  })
  permalink!: string;
}

// ─── Settings, festivals and compliance rules ───────────────────────────────

export class SocialSettingsDto {
  @ApiProperty({ enum: SocialApprovalMode }) @IsEnum(SocialApprovalMode) postApproval!: SocialApprovalMode;
  @ApiProperty({ minimum: 0, maximum: 1440 }) @IsInt() @Min(0) @Max(1440) latePublishMinutes!: number;
  @ApiProperty({ minimum: 1, maximum: 10 }) @IsInt() @Min(1) @Max(10) publishMaxAttempts!: number;
}

export class FestivalItemDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ example: '2027-10-29' }) @Matches(DATE) date!: string;
  @ApiPropertyOptional({ default: 14, minimum: 0, maximum: 90 }) @IsOptional() @IsInt() @Min(0) @Max(90) reminderDays?: number;
}

export class FestivalsDto {
  @ApiProperty() @IsInt() @Min(2000) @Max(2100) year!: number;
  @ApiProperty({ type: [FestivalItemDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => FestivalItemDto)
  items!: FestivalItemDto[];
}

export class FestivalQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;
}

export class ComplianceRuleItemDto {
  @ApiPropertyOptional({ description: 'An existing rule to change; leave out to add one' }) @IsOptional() @IsUUID() id?: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(blankToUndefined)
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  projectId?: string | null;
  @ApiProperty({ enum: ComplianceRuleKind }) @IsEnum(ComplianceRuleKind) kind!: ComplianceRuleKind;
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 500) value!: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() active?: boolean;
}

export class ComplianceRulesDto {
  @ApiProperty({ type: [ComplianceRuleItemDto] })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ComplianceRuleItemDto)
  items!: ComplianceRuleItemDto[];
}
