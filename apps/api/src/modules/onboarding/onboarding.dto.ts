import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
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
import { OnboardingStatus, StepRequirement } from '@reos/db';
import { PageQuery } from '../../common/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class OnboardingQuery extends PageQuery {
  @ApiPropertyOptional({ enum: OnboardingStatus }) @IsOptional() @IsEnum(OnboardingStatus) status?: OnboardingStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional({ description: 'Only checklists in progress with a step past its due date' })
  @IsOptional()
  @IsIn(['yes'])
  overdue?: 'yes';
}

export class StepDoneDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
}

export class StepReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class TemplateStepDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 120) name!: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) description?: string;
  @ApiProperty() @IsBoolean() required!: boolean;
  @ApiProperty({ description: 'Days after the booking is confirmed' }) @IsInt() @Min(0) @Max(365) dueDays!: number;
  @ApiPropertyOptional({
    enum: StepRequirement,
    description: 'What must be true before the step can be marked done. Default NONE.',
  })
  @IsOptional()
  @IsEnum(StepRequirement)
  requirement?: StepRequirement;
}

export class TemplateDto {
  @ApiProperty({ type: [TemplateStepDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => TemplateStepDto)
  steps!: TemplateStepDto[];
}
