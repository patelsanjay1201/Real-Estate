import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import { DocumentCategory } from '@reos/db';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

/** Fields sent with the file in a multipart form. */
export class UploadDocumentDto {
  @ApiProperty({ enum: DocumentCategory }) @IsEnum(DocumentCategory) category!: DocumentCategory;
  @ApiPropertyOptional() @IsOptional() @Transform(blankToUndefined) @IsUUID() bookingId?: string;
  @ApiPropertyOptional({ description: 'Attach to this onboarding step of the same lead' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUUID()
  onboardingStepId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class DocumentQuery {
  @ApiPropertyOptional({ description: 'Include archived documents' }) @IsOptional() @IsIn(['yes']) archived?: 'yes';
}

export class DocumentReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}
