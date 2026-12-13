import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod, PaymentPlanStatus, PaymentStatus, RefundStatus } from '@reos/db';
import { PageQuery } from '../../common/pagination';
import { MINOR_UNITS } from '../inventory/money';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class InstallmentDto {
  @ApiProperty({ example: 'On booking' }) @Transform(trim) @IsString() @Length(2, 120) name!: string;
  @ApiProperty({ example: '2027-01-15' })
  @Matches(DATE, { message: 'dueDate must be a date like 2027-01-15' })
  @IsISO8601({ strict: true })
  dueDate!: string;
  @ApiProperty({ description: 'Minor units (paise) as a string' })
  @Matches(MINOR_UNITS, { message: 'amountMinor must be a positive whole number of paise, as a string' })
  amountMinor!: string;
}

export class PlanDto {
  @ApiProperty({ type: [InstallmentDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => InstallmentDto)
  installments!: InstallmentDto[];
}

export class RecordPaymentDto {
  @ApiProperty()
  @Matches(MINOR_UNITS, { message: 'amountMinor must be a positive whole number of paise, as a string' })
  amountMinor!: string;
  @ApiProperty({ example: '2026-12-13' })
  @Matches(DATE, { message: 'receivedOn must be a date like 2026-12-13' })
  @IsISO8601({ strict: true })
  receivedOn!: string;
  @ApiProperty({ enum: PaymentMethod }) @IsEnum(PaymentMethod) method!: PaymentMethod;
  @ApiPropertyOptional({ description: 'UTR, cheque number or transaction id' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  reference?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class RefundDto {
  @ApiProperty()
  @Matches(MINOR_UNITS, { message: 'amountMinor must be a positive whole number of paise, as a string' })
  amountMinor!: string;
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class ReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(3, 500) reason!: string;
}

export class PaidOutDto {
  @ApiProperty({ description: 'The bank reference of the refund transfer' })
  @Transform(trim)
  @IsString()
  @Length(3, 100)
  reference!: string;
}

export class PaymentQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PaymentStatus }) @IsOptional() @IsEnum(PaymentStatus) status?: PaymentStatus;
  @ApiPropertyOptional({ description: 'Only payments recorded by someone else and waiting for confirmation' })
  @IsOptional()
  @IsIn(['yes'])
  awaitingMyDecision?: 'yes';
}

export class PlanQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PaymentPlanStatus }) @IsOptional() @IsEnum(PaymentPlanStatus) status?: PaymentPlanStatus;
  @ApiPropertyOptional({ description: 'Only plans sent by someone else and waiting for approval' })
  @IsOptional()
  @IsIn(['yes'])
  awaitingMyDecision?: 'yes';
}

export class RefundQuery extends PageQuery {
  @ApiPropertyOptional({ enum: RefundStatus }) @IsOptional() @IsEnum(RefundStatus) status?: RefundStatus;
}
