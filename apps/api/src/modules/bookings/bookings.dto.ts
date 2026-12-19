import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { BookingStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';
import { MINOR_UNITS } from '../inventory/money';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class RequestBookingDto {
  @ApiProperty() @IsUUID() unitId!: string;
  @ApiProperty({ description: 'Price agreed with the customer, in minor units (paise) as a string; at most the approved list price' })
  @Matches(MINOR_UNITS, { message: 'agreedPriceMinor must be a positive whole number of paise, as a string' })
  agreedPriceMinor!: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
}

export class ReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class BookingQuery extends PageQuery {
  @ApiPropertyOptional({ enum: BookingStatus }) @IsOptional() @IsEnum(BookingStatus) status?: BookingStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
  @ApiPropertyOptional({ description: 'Only bookings (or cancellations) waiting for someone other than you to decide' })
  @IsOptional()
  @IsIn(['yes'])
  awaitingMyDecision?: 'yes';
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class AgreementSentDto {
  @ApiPropertyOptional({ description: 'For example how it was sent, or the draft version' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class AgreementSignedDto {
  @ApiProperty({ example: '2026-12-18', description: 'The date written on the signed agreement' })
  @Matches(DATE, { message: 'signedOn must be a date like 2026-12-18' })
  @IsISO8601({ strict: true })
  signedOn!: string;
  @ApiPropertyOptional({ description: 'Registration or document number of the signed agreement' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  registrationRef?: string;
}
