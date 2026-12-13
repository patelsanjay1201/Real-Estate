import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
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
