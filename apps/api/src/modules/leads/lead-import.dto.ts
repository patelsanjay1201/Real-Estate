import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeadSource } from '@reos/db';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => {
  const v = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : value;
  return v === '' ? undefined : v;
};

/**
 * One spreadsheet row. Every cell is text and every column except name and phone is optional;
 * the server checks each value and reports problems per row instead of failing the whole file.
 */
export class ImportLeadRow {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @ApiPropertyOptional({ description: 'e.g. 99acres, MagicBricks, Website, WALK_IN' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  source?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) campaign?: string;
  @ApiPropertyOptional({ description: 'Project name' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(200) project?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) message?: string;
  @ApiPropertyOptional({ description: 'e.g. "85 L", "1.1 - 1.25 Cr", "85,00,000"; kept as text when it cannot be read' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  budget?: string;
  @ApiPropertyOptional({ description: "e.g. 3 BHK: matched to the project's unit types, otherwise read as bedrooms" })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  unitType?: string;
  @ApiPropertyOptional({ description: "Owner's sign-in email" })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(254)
  ownerEmail?: string;
  @ApiPropertyOptional({ description: 'yes / no: the person agreed to WhatsApp, SMS and email' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(10)
  consent?: string;
}

export class ImportDefaults {
  @ApiProperty({ enum: LeadSource, description: 'For rows without a source column' }) @IsEnum(LeadSource) source!: LeadSource;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) campaign?: string;
  @ApiPropertyOptional({ description: 'For rows without an owner email; empty leaves them unassigned' })
  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class ImportLeadsDto {
  @ApiProperty({ example: '99acres-export-december.csv' }) @Transform(trim) @IsString() @Length(1, 200) fileName!: string;
  @ApiPropertyOptional({ description: 'Check every row and report what would happen, without saving anything' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
  @ApiProperty({ type: ImportDefaults }) @ValidateNested() @Type(() => ImportDefaults) defaults!: ImportDefaults;
  @ApiProperty({ type: [ImportLeadRow] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ImportLeadRow)
  rows!: ImportLeadRow[];
}
