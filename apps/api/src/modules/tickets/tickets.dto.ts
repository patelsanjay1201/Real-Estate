import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { TicketCategory, TicketPriority, TicketStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Reads the raw value, so the text "false" from a form or a query is false. */
const bool = ({ obj, key }: { obj: Record<string, unknown>; key: string }) =>
  obj[key] === true || obj[key] === 'true' ? true : obj[key] === false || obj[key] === 'false' ? false : obj[key];

export class PortalCreateTicketDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 150) subject!: string;
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 5000) message!: string;
  @ApiProperty({ enum: TicketCategory }) @IsEnum(TicketCategory) category!: TicketCategory;
  @ApiPropertyOptional() @IsOptional() @IsUUID() bookingId?: string;
}

export class CreateTicketDto extends PortalCreateTicketDto {
  @ApiPropertyOptional({ enum: TicketPriority, default: 'NORMAL' }) @IsOptional() @IsEnum(TicketPriority) priority?: TicketPriority;
  @ApiPropertyOptional({ description: 'Who handles it; without it the category decides' }) @IsOptional() @IsUUID() assigneeId?: string;
}

export class UpdateTicketDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(3, 150) subject?: string;
  @ApiPropertyOptional({ enum: TicketCategory }) @IsOptional() @IsEnum(TicketCategory) category?: TicketCategory;
  @ApiPropertyOptional({ enum: TicketPriority, description: 'Also sets the deadlines of that priority' })
  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;
  @ApiPropertyOptional({ nullable: true, description: 'null leaves it unassigned' }) @IsOptional() @IsUUID() assigneeId?: string | null;
}

export class PortalMessageDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 5000) message!: string;
}

export class MessageDto extends PortalMessageDto {
  @ApiPropertyOptional({ description: 'An internal note: the customer never sees it' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  internal?: boolean;
  @ApiPropertyOptional({ description: 'The next step is the customer’s: the resolution deadline pauses until they reply' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  waitForCustomer?: boolean;
}

export class TicketStatusDto {
  @ApiProperty({ enum: ['IN_PROGRESS', 'WAITING_ON_CUSTOMER'] })
  @IsIn(['IN_PROGRESS', 'WAITING_ON_CUSTOMER'])
  status!: 'IN_PROGRESS' | 'WAITING_ON_CUSTOMER';
}

/** The customer reads this text. */
export class TicketTextDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 5000) message!: string;
}

export class RatingDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating!: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) comment?: string;
}

export class TicketQuery extends PageQuery {
  @ApiPropertyOptional({ enum: TicketStatus }) @IsOptional() @IsEnum(TicketStatus) status?: TicketStatus;
  @ApiPropertyOptional({ enum: TicketPriority }) @IsOptional() @IsEnum(TicketPriority) priority?: TicketPriority;
  @ApiPropertyOptional({ enum: TicketCategory }) @IsOptional() @IsEnum(TicketCategory) category?: TicketCategory;
  @ApiPropertyOptional({
    enum: ['open', 'mine', 'unassigned', 'overdue'],
    description: 'open: not resolved or closed; the others are open tickets given to me, given to nobody, or past a deadline',
  })
  @IsOptional()
  @IsIn(['open', 'mine', 'unassigned', 'overdue'])
  view?: 'open' | 'mine' | 'unassigned' | 'overdue';
  @ApiPropertyOptional() @IsOptional() @IsUUID() leadId?: string;
  @ApiPropertyOptional({ description: 'A ticket number, or part of the subject or the customer’s name' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class RouteDto {
  @ApiProperty({ enum: TicketCategory }) @IsEnum(TicketCategory) category!: TicketCategory;
  @ApiProperty({ nullable: true }) @IsOptional() @IsUUID() assigneeId!: string | null;
}

export class TargetDto {
  @ApiProperty({ enum: TicketPriority }) @IsEnum(TicketPriority) priority!: TicketPriority;
  @ApiProperty({ description: 'Working minutes; 0 for no deadline' }) @IsInt() @Min(0) @Max(100_000) firstResponseMinutes!: number;
  @ApiProperty({ description: 'Working minutes; 0 for no deadline' }) @IsInt() @Min(0) @Max(100_000) resolveMinutes!: number;
}

export class TicketSettingsDto {
  @ApiProperty({ type: [RouteDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique((r: RouteDto) => r?.category)
  @ValidateNested({ each: true })
  @Type(() => RouteDto)
  routes!: RouteDto[];
  @ApiProperty({ type: [TargetDto] })
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique((r: TargetDto) => r?.priority)
  @ValidateNested({ each: true })
  @Type(() => TargetDto)
  targets!: TargetDto[];
}
