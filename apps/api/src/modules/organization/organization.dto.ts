import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';

export class UpdateOrganizationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional({ example: 'Asia/Kolkata' }) @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @ApiPropertyOptional({ description: 'Working minutes to make first contact with a captured lead; 0 switches response SLAs off' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10080)
  slaResponseMinutes?: number;
  @ApiPropertyOptional({ description: 'Working minutes between escalation steps' })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(10080)
  slaEscalateMinutes?: number;
  @ApiPropertyOptional({ description: 'Hand an uncontacted lead to someone else through the assignment rules as the last step' })
  @IsOptional()
  @IsBoolean()
  slaAutoReassign?: boolean;
  @ApiPropertyOptional({ description: 'Working day start, minutes after midnight' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  workdayStartMinute?: number;
  @ApiPropertyOptional({ description: 'Working day end, minutes after midnight' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  workdayEndMinute?: number;
  @ApiPropertyOptional({
    description: "Working minutes to answer a customer's WhatsApp message before the reply task is due; 0 switches the rule off",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10080)
  followUpReplyMinutes?: number;
  @ApiPropertyOptional({
    description: 'Working minutes after an answered voice agent call before the follow-up call is due; 0 switches the rule off',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10080)
  followUpCallMinutes?: number;
}

export class CreateCompanyDto {
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) reraNumber?: string;
}
export class UpdateCompanyDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) reraNumber?: string;
}

export class CreateBranchDto {
  @ApiProperty() @IsUUID() companyId!: string;
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
}
export class UpdateBranchDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
}

export class CreateDepartmentDto {
  @ApiProperty() @IsUUID() branchId!: string;
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
}
export class UpdateDepartmentDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
}

export class CreateTeamDto {
  @ApiProperty() @IsUUID() departmentId!: string;
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
  @ApiPropertyOptional({ description: 'Membership id of the team manager' }) @IsOptional() @IsUUID() managerId?: string;
}
export class UpdateTeamDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() managerId?: string;
}

export class TeamMemberDto {
  @ApiProperty() @IsUUID() membershipId!: string;
}

export class ParentFilter {
  @ApiPropertyOptional() @IsOptional() @IsUUID() parentId?: string;
}
