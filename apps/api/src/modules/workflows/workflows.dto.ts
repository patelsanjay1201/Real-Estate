import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class CreateWorkflowDto {
  @ApiProperty({ maxLength: 120 }) @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) description?: string;
  /** { trigger, steps }; see GET /workflows/catalog. Checked in full by the service. */
  @ApiProperty({ type: Object }) @IsObject() definition!: Record<string, unknown>;
}

export class UpdateWorkflowDto {
  @ApiPropertyOptional({ maxLength: 120 }) @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ type: Object }) @IsOptional() @IsObject() definition?: Record<string, unknown>;
  /** The version you edited, for optimistic locking. */
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) version!: number;
}

export const STATUS_CHANGES = ['ACTIVE', 'PAUSED', 'ARCHIVED'] as const;

export class WorkflowStatusDto {
  @ApiProperty({ enum: STATUS_CHANGES }) @IsIn(STATUS_CHANGES) status!: (typeof STATUS_CHANGES)[number];
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) version!: number;
}

export class WorkflowListQuery {
  @ApiPropertyOptional({ description: 'Include archived workflows' }) @IsOptional() @IsIn(['true', 'false']) archived?: 'true' | 'false';
}

export const RUN_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;

export class RunQuery extends PageQuery {
  @ApiPropertyOptional({ enum: RUN_STATUSES }) @IsOptional() @IsIn(RUN_STATUSES) status?: (typeof RUN_STATUSES)[number];
}
