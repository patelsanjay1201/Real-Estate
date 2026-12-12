import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { MemberStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';

const ROLE_KEY = /^[a-z][a-z0-9_]{2,39}$/;

export class InviteMemberDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty() @IsString() @Length(2, 120) fullName!: string;
  @ApiProperty({ type: [String], example: ['sales_executive'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @Matches(ROLE_KEY, { each: true })
  roleKeys!: string[];
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) employeeCode?: string;
}

export class UpdateMemberDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @Matches(ROLE_KEY, { each: true })
  roleKeys?: string[];
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) employeeCode?: string;
}

export class MemberQuery extends PageQuery {
  @ApiPropertyOptional({ enum: MemberStatus }) @IsOptional() @IsEnum(MemberStatus) status?: MemberStatus;
  @ApiPropertyOptional({ description: 'Matches name or email' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
}
