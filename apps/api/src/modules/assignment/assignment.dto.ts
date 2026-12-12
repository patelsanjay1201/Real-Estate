import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AssignmentMethod, LeadSource } from '@reos/db';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateAssignmentRuleDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 80) name!: string;
  @ApiPropertyOptional({ enum: LeadSource, isArray: true, description: 'Empty or missing means any source' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsEnum(LeadSource, { each: true })
  sources?: LeadSource[];
  @ApiPropertyOptional({ nullable: true, description: 'Missing or null means any project' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  projectId?: string | null;
  @ApiProperty({ enum: AssignmentMethod }) @IsEnum(AssignmentMethod) method!: AssignmentMethod;
  @ApiProperty({ type: [String], description: 'The pool, in turn order' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  memberIds!: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateAssignmentRuleDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: LeadSource, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsEnum(LeadSource, { each: true })
  sources?: LeadSource[];
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() projectId?: string | null;
  @ApiPropertyOptional({ enum: AssignmentMethod }) @IsOptional() @IsEnum(AssignmentMethod) method?: AssignmentMethod;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  memberIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class ReorderAssignmentRulesDto {
  @ApiProperty({ type: [String], description: 'Every rule id, in the order they should be tried' })
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}
