import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A positive whole number of minor units (paise, cents) as a string. */
const POSITIVE_MINOR = /^[1-9]\d{0,15}$/;
const MINOR = /^(0|[1-9]\d{0,15})$/;
const CURRENCY = /^[A-Z]{3}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToUndefined = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' ? undefined : v;
};

export class SplitLineDto {
  @ApiProperty({ enum: ['PLATFORM', 'PROJECT', 'MONTH'] }) @IsIn(['PLATFORM', 'PROJECT', 'MONTH']) dimension!:
    'PLATFORM' | 'PROJECT' | 'MONTH';
  @ApiProperty({ example: 'META', description: 'META or GOOGLE, a project id, or a month like 2026-12' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  key!: string;
  @ApiProperty({ type: String, example: '5000000' })
  @Matches(MINOR, { message: 'amountMinor must be a whole number of minor units as a string' })
  amountMinor!: string;
}

export class RequestBudgetDto {
  @ApiProperty({ enum: ['DAILY', 'LIFETIME'] }) @IsIn(['DAILY', 'LIFETIME']) type!: 'DAILY' | 'LIFETIME';
  @ApiPropertyOptional({ example: 'INR', description: "The ad account's currency; defaults to the organization's" })
  @IsOptional()
  @Matches(CURRENCY, { message: 'currency must be a three-letter code like INR or USD' })
  currency?: string;
  @ApiPropertyOptional({ type: String, description: 'Daily budgets: the amount per day in minor units, excluding GST' })
  @ValidateIf((o: RequestBudgetDto) => o.type === 'DAILY')
  @Matches(POSITIVE_MINOR, { message: 'dailyMinor must be a positive whole number of minor units as a string' })
  dailyMinor?: string;
  @ApiPropertyOptional({ type: String, description: 'Lifetime budgets: the whole amount in minor units, excluding GST' })
  @ValidateIf((o: RequestBudgetDto) => o.type === 'LIFETIME')
  @Matches(POSITIVE_MINOR, { message: 'lifetimeMinor must be a positive whole number of minor units as a string' })
  lifetimeMinor?: string;
  @ApiProperty({ example: '2026-12-24' })
  @Matches(DATE, { message: 'startDate must be a date like 2026-12-24' })
  @IsISO8601({ strict: true })
  startDate!: string;
  @ApiProperty({ example: '2027-01-22' })
  @Matches(DATE, { message: 'endDate must be a date like 2027-01-22' })
  @IsISO8601({ strict: true })
  endDate!: string;
  @ApiPropertyOptional({ type: [SplitLineDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => SplitLineDto)
  split?: SplitLineDto[];
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) note?: string;
}

export class ApproveBudgetDto {
  @ApiPropertyOptional({ type: String, description: 'Daily budgets: approve a lower daily amount than asked' })
  @IsOptional()
  @Matches(POSITIVE_MINOR, { message: 'approvedDailyMinor must be a positive whole number of minor units as a string' })
  approvedDailyMinor?: string;
  @ApiPropertyOptional({ type: String, description: 'Lifetime budgets: approve a lower amount than asked' })
  @IsOptional()
  @Matches(POSITIVE_MINOR, { message: 'approvedTotalMinor must be a positive whole number of minor units as a string' })
  approvedTotalMinor?: string;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(1000) note?: string;
}

export class DecisionNoteDto {
  @ApiProperty({ maxLength: 1000, description: 'Why: the requester sees this' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}

export class SpendEntryDto {
  @ApiProperty({ example: '2026-12-22' })
  @Matches(DATE, { message: 'date must be a date like 2026-12-22' })
  @IsISO8601({ strict: true })
  date!: string;
  @ApiProperty({ type: String, description: "The day's spend in minor units, excluding GST. 0 corrects a wrong day." })
  @Matches(MINOR, { message: 'amountMinor must be a whole number of minor units as a string' })
  amountMinor!: string;
  @ApiPropertyOptional({ example: 'USD', description: "Defaults to the budget's currency, else the organization's" })
  @IsOptional()
  @Matches(CURRENCY, { message: 'currency must be a three-letter code like INR or USD' })
  currency?: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(500) note?: string;
}

export class SetSpendDto {
  @ApiProperty({ type: [SpendEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(62)
  @ValidateNested({ each: true })
  @Type(() => SpendEntryDto)
  entries!: SpendEntryDto[];
}

export class SpendQuery {
  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DATE, { message: 'from must be a date like 2026-12-01' })
  from?: string;
  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DATE, { message: 'to must be a date like 2026-12-31' })
  to?: string;
}

export class BudgetSettingsDto {
  @ApiProperty({ type: [Number], example: [80, 100] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(200, { each: true })
  thresholds!: number[];
  @ApiProperty({ example: 20 }) @IsInt() @Min(1) @Max(1000) dailyOverPlanPercent!: number;
  @ApiProperty({ example: 5 }) @IsInt() @Min(0) @Max(50) safetyBufferPercent!: number;
  @ApiProperty({ description: 'Pause the campaign here when spend reaches the safety buffer' }) @IsBoolean() autoPause!: boolean;
  @ApiProperty({ example: 60 }) @IsInt() @Min(5) @Max(1440) applyWithinMinutes!: number;
  @ApiProperty() @IsBoolean() notifyApprovers!: boolean;
  @ApiProperty() @IsBoolean() email!: boolean;
}
