import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ProjectStatus, UnitCategory, UnitStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';
import { MINOR_UNITS } from './money';

const AREA = /^\d{1,8}(\.\d{1,2})?$/;

export class CreateProjectDto {
  @ApiProperty() @IsUUID() companyId!: string;
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
  @ApiProperty() @IsString() @Length(2, 80) city!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) locality?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) reraNumber?: string;
  @ApiPropertyOptional({ enum: ProjectStatus }) @IsOptional() @IsEnum(ProjectStatus) status?: ProjectStatus;
  @ApiPropertyOptional({ example: '2028-03-31' }) @IsOptional() @IsDateString({ strict: true }) possessionDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) description?: string;
}

export class UpdateProjectDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 80) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) locality?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) reraNumber?: string;
  @ApiPropertyOptional({ enum: ProjectStatus }) @IsOptional() @IsEnum(ProjectStatus) status?: ProjectStatus;
  @ApiPropertyOptional() @IsOptional() @IsDateString({ strict: true }) possessionDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) description?: string;
}

export class ProjectQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ProjectStatus }) @IsOptional() @IsEnum(ProjectStatus) status?: ProjectStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class CreateTowerDto {
  @ApiProperty() @IsString() @Length(1, 60) name!: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(300) floors?: number;
}
export class UpdateTowerDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) name?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(300) floors?: number;
}

export class CreateUnitTypeDto {
  @ApiProperty({ example: '2 BHK' }) @IsString() @Length(1, 60) name!: string;
  @ApiProperty({ enum: UnitCategory }) @IsEnum(UnitCategory) category!: UnitCategory;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) bedrooms?: number;
}
export class UpdateUnitTypeDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) name?: string;
  @ApiPropertyOptional({ enum: UnitCategory }) @IsOptional() @IsEnum(UnitCategory) category?: UnitCategory;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) bedrooms?: number;
}

export class CreateUnitDto {
  @ApiProperty() @IsString() @Length(1, 30) unitNumber!: string;
  @ApiProperty() @IsUUID() unitTypeId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() towerId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(-5) @Max(300) floor?: number;
  @ApiProperty({ example: '1050.50' }) @Matches(AREA) carpetAreaSqft!: string;
  @ApiPropertyOptional() @IsOptional() @Matches(AREA) builtUpAreaSqft?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) facing?: string;
}

export class UpdateUnitDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 30) unitNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() unitTypeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() towerId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(-5) @Max(300) floor?: number;
  @ApiPropertyOptional() @IsOptional() @Matches(AREA) carpetAreaSqft?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(AREA) builtUpAreaSqft?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) facing?: string;
}

export class ImportUnitRow {
  @ApiProperty() @IsString() unitNumber!: string;
  @ApiProperty({ description: 'Unit type name, e.g. "2 BHK"' }) @IsString() unitType!: string;
  @ApiPropertyOptional({ description: 'Tower name' }) @IsOptional() @IsString() tower?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() floor?: string;
  @ApiProperty() @IsString() carpetAreaSqft!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() builtUpAreaSqft?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() facing?: string;
}

export class ImportUnitsDto {
  @ApiProperty({ type: [ImportUnitRow] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ImportUnitRow)
  rows!: ImportUnitRow[];
}

export class UnitQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() towerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() unitTypeId?: string;
  @ApiPropertyOptional({ enum: UnitStatus }) @IsOptional() @IsEnum(UnitStatus) status?: UnitStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() floor?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumberString() minCarpetAreaSqft?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumberString() maxCarpetAreaSqft?: string;
  @ApiPropertyOptional({ description: 'Unit number contains' }) @IsOptional() @IsString() @MaxLength(30) q?: string;
}

export class BlockUnitDto {
  @ApiProperty() @IsString() @Length(3, 300) reason!: string;
}

export class CreateHoldDto {
  @ApiPropertyOptional({ description: 'Defaults to the maximum (HOLD_MAX_HOURS)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  hours?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class PriceItemDto {
  @ApiProperty() @IsUUID() unitId!: string;
  @ApiProperty({ description: 'Price in minor units (paise), as a string', example: '7500000000' })
  @Matches(MINOR_UNITS, { message: 'priceMinor must be a positive whole number of minor units' })
  priceMinor!: string;
}

export class CreatePriceListDto {
  @ApiProperty() @IsString() @Length(2, 120) name!: string;
  @ApiProperty({ type: [PriceItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => PriceItemDto)
  items!: PriceItemDto[];
}

export class ReplacePriceItemsDto {
  @ApiProperty({ type: [PriceItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => PriceItemDto)
  items!: PriceItemDto[];
}

export class RejectPriceListDto {
  @ApiProperty() @IsString() @Length(3, 500) reason!: string;
}
