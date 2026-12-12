import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsEnum, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { ALL_PERMISSIONS, DataScope, type PermissionKey } from '@reos/db';

export class CreateRoleDto {
  @ApiProperty({ example: 'site_coordinator' }) @Matches(/^[a-z][a-z0-9_]{2,39}$/) key!: string;
  @ApiProperty() @IsString() @Length(2, 80) name!: string;
  @ApiProperty({ enum: DataScope }) @IsEnum(DataScope) scope!: DataScope;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayUnique() @IsIn(ALL_PERMISSIONS, { each: true }) permissions!: PermissionKey[];
}

export class UpdateRoleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 80) name?: string;
  @ApiPropertyOptional({ enum: DataScope }) @IsOptional() @IsEnum(DataScope) scope?: DataScope;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(ALL_PERMISSIONS, { each: true })
  permissions?: PermissionKey[];
}
