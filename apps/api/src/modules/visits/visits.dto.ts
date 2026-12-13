import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { SiteVisitStatus, VisitInterest } from '@reos/db';
import { PageQuery } from '../../common/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ScheduleVisitDto {
  @ApiProperty() @IsUUID() projectId!: string;
  @ApiProperty({ example: '2026-12-20T05:30:00Z' }) @IsISO8601({ strict: true }) scheduledAt!: string;
  @ApiPropertyOptional({ default: 60, minimum: 15, maximum: 480 }) @IsOptional() @IsInt() @Min(15) @Max(480) durationMinutes?: number;
  @ApiPropertyOptional({
    description: "Who meets the customer: the lead's owner or you. Defaults to the owner, or you for an unowned lead.",
  })
  @IsOptional()
  @IsUUID()
  hostId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
}

export class RescheduleVisitDto {
  @ApiProperty() @IsISO8601({ strict: true }) scheduledAt!: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(15) @Max(480) durationMinutes?: number;
  @ApiPropertyOptional({ description: "The lead's owner or you" }) @IsOptional() @IsUUID() hostId?: string;
  @ApiProperty({ description: 'Why it moved' }) @Transform(trim) @IsString() @Length(1, 500) reason!: string;
}

export class CompleteVisitDto {
  @ApiProperty({ enum: VisitInterest }) @IsEnum(VisitInterest) interest!: VisitInterest;
  @ApiProperty({ description: 'What the customer said and liked' }) @Transform(trim) @IsString() @Length(1, 2000) feedback!: string;
  @ApiPropertyOptional({ description: 'What happens next' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(500) nextStep?: string;
  @ApiPropertyOptional({ description: "Sets the lead's next follow-up" }) @IsOptional() @IsISO8601({ strict: true }) followUpAt?: string;
}

export class NoShowDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
  @ApiPropertyOptional({ description: "Sets the lead's next follow-up" }) @IsOptional() @IsISO8601({ strict: true }) followUpAt?: string;
}

export class CancelVisitDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 500) reason!: string;
}

export class VisitQuery extends PageQuery {
  @ApiProperty({ description: 'Start of the range (inclusive)' }) @IsISO8601({ strict: true }) from!: string;
  @ApiProperty({ description: 'End of the range (exclusive), at most 62 days after from' }) @IsISO8601({ strict: true }) to!: string;
  @ApiPropertyOptional({ description: '"me" or a membership id' }) @IsOptional() @IsString() host?: string;
  @ApiPropertyOptional({ enum: SiteVisitStatus }) @IsOptional() @IsEnum(SiteVisitStatus) status?: SiteVisitStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
}
