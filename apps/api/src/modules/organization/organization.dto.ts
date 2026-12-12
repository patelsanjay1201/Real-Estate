import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';

export class UpdateOrganizationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional({ example: 'Asia/Kolkata' }) @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @ApiPropertyOptional({ example: 'INR' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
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
