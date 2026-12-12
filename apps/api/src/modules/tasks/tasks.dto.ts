import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { TaskPriority, TaskType } from '@reos/db';
import { PageQuery } from '../../common/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateTaskDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 200) title!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @ApiPropertyOptional({ enum: TaskType }) @IsOptional() @IsEnum(TaskType) type?: TaskType;
  @ApiPropertyOptional({ enum: TaskPriority }) @IsOptional() @IsEnum(TaskPriority) priority?: TaskPriority;
  @ApiProperty({ example: '2026-12-14T10:00:00Z' }) @IsISO8601({ strict: true }) dueAt!: string;
  @ApiPropertyOptional({ description: 'Defaults to you' }) @IsOptional() @IsUUID() assigneeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() leadId?: string;
}

export class UpdateTaskDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 200) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @ApiPropertyOptional({ enum: TaskType }) @IsOptional() @IsEnum(TaskType) type?: TaskType;
  @ApiPropertyOptional({ enum: TaskPriority }) @IsOptional() @IsEnum(TaskPriority) priority?: TaskPriority;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) dueAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() assigneeId?: string;
}

export class CompleteTaskDto {
  @ApiPropertyOptional({ description: 'What happened' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) outcome?: string;
}

export class CancelTaskDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class TaskQuery extends PageQuery {
  @ApiPropertyOptional({ description: '"me" (default), "all" within your scope, or a member id' })
  @IsOptional()
  @Matches(/^(me|all|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, {
    message: 'assignee must be "me", "all" or a member id',
  })
  assignee?: string;
  @ApiPropertyOptional({ enum: ['open', 'done', 'cancelled', 'all'], default: 'open' })
  @IsOptional()
  @IsIn(['open', 'done', 'cancelled', 'all'])
  status?: string;
  @ApiPropertyOptional({ enum: ['overdue', 'today', 'upcoming', 'any'], default: 'any', description: 'In the organization timezone' })
  @IsOptional()
  @IsIn(['overdue', 'today', 'upcoming', 'any'])
  due?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() leadId?: string;
}
