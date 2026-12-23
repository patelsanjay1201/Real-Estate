import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { Equals, IsEmail, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { CommissionType, PartnerCommissionStatus, PartnerRegistrationStatus, PartnerStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';
import { MINOR_UNITS } from '../inventory/money';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
/** Upper case, no spaces; an empty field clears the value. */
const code = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() || null : value);

export class CreatePartnerDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 150) firmName!: string;
  @ApiPropertyOptional({ description: 'RERA agent registration number; needed before the partner is activated', nullable: true })
  @IsOptional()
  @Transform(code)
  @IsString()
  @Length(3, 60)
  reraNumber?: string | null;
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 120) contactName!: string;
  @ApiProperty() @Transform(trim) @IsString() @Length(5, 30) phone!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(lower) @IsEmail() @MaxLength(254) email?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) city?: string | null;
  @ApiPropertyOptional({ example: 'ABCDE1234F', nullable: true })
  @IsOptional()
  @Transform(code)
  @Matches(/^[A-Z]{5}\d{4}[A-Z]$/, { message: 'pan must look like ABCDE1234F' })
  pan?: string | null;
  @ApiPropertyOptional({ example: '27ABCDE1234F1Z5', nullable: true })
  @IsOptional()
  @Transform(code)
  @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, { message: 'gstin must look like 27ABCDE1234F1Z5' })
  gstin?: string | null;
  @ApiPropertyOptional({ enum: CommissionType, description: 'Send it with the matching rate or amount' })
  @IsOptional()
  @IsEnum(CommissionType)
  commissionType?: CommissionType;
  @ApiPropertyOptional({ description: 'For PERCENT: hundredths of a percent of the agreed price; 200 is 2%' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  commissionRateBps?: number;
  @ApiPropertyOptional({ description: 'For FIXED: minor units (paise) as a string' })
  @IsOptional()
  @Matches(MINOR_UNITS, { message: 'commissionFixedMinor must be a positive whole number of paise, as a string' })
  commissionFixedMinor?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string | null;
  @ApiPropertyOptional({ description: 'The member who looks after this partner', nullable: true })
  @IsOptional()
  @IsUUID()
  managerId?: string | null;
}

export class UpdatePartnerDto extends PartialType(CreatePartnerDto) {}

export class PartnerQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PartnerStatus }) @IsOptional() @IsEnum(PartnerStatus) status?: PartnerStatus;
  @ApiPropertyOptional({ description: 'Part of the firm name, contact name or RERA number' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class PartnerSettingsDto {
  @ApiProperty({ description: 'Days a registered customer stays protected; new registrations only' })
  @IsInt()
  @Min(1)
  @Max(730)
  protectionDays!: number;
}

export class ReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class RegisterCustomerDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 120) fullName!: string;
  @ApiProperty() @Transform(trim) @IsString() @Length(5, 30) phone!: string;
  @ApiPropertyOptional() @IsOptional() @Transform(lower) @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(100) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) requirements?: string;
  @ApiProperty({ description: 'The customer agreed that their details are shared and that they may be called' })
  @Equals(true, { message: 'customerConsent: confirm that the customer agreed to be contacted' })
  customerConsent!: boolean;
}

export class RegistrationQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PartnerRegistrationStatus })
  @IsOptional()
  @IsEnum(PartnerRegistrationStatus)
  status?: PartnerRegistrationStatus;
}

export class InvitePartnerUserDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(2, 120) fullName!: string;
  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254) email!: string;
}

export class CommissionQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PartnerCommissionStatus })
  @IsOptional()
  @IsEnum(PartnerCommissionStatus)
  status?: PartnerCommissionStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() partnerId?: string;
  @ApiPropertyOptional({ description: 'Only commissions waiting for someone other than you to decide' })
  @IsOptional()
  @IsIn(['yes'])
  awaitingMyDecision?: 'yes';
  @ApiPropertyOptional({ description: 'Only commissions paid on a booking that was cancelled afterwards' })
  @IsOptional()
  @IsIn(['yes'])
  toRecover?: 'yes';
}

export class SubmitCommissionDto {
  @ApiPropertyOptional({ description: 'Minor units as a string, when it differs from the computed amount' })
  @IsOptional()
  @Matches(MINOR_UNITS, { message: 'amountMinor must be a positive whole number of paise, as a string' })
  amountMinor?: string;
  @ApiPropertyOptional({ description: 'Why the amount differs from the computed one; needed when it does' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  adjustReason?: string;
}

export class PaidDto {
  @ApiProperty({ description: 'Bank reference (UTR) or cheque number of the payment made outside the app' })
  @Transform(trim)
  @IsString()
  @Length(3, 100)
  reference!: string;
}

export class PartnerRequestCodeDto {
  @ApiProperty({ example: 'demo', description: "The developer's organization, as in the portal link" })
  @Transform(lower)
  @IsString()
  @Length(2, 63)
  organization!: string;
  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254) email!: string;
}

export class PartnerVerifyCodeDto extends PartnerRequestCodeDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/, { message: 'code must be the 6 digits from the email' })
  code!: string;
}

export class PortalPageQuery extends PageQuery {
  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  declare limit: number;
}
