import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class AnalyticsQuery {
  @ApiProperty({ example: '2026-12-01', description: "First day, in the organization's timezone" })
  @Matches(DATE, { message: 'from must be a date like 2026-12-01' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ example: '2026-12-31', description: "Last day (included), in the organization's timezone" })
  @Matches(DATE, { message: 'to must be a date like 2026-12-31' })
  @IsISO8601({ strict: true })
  to!: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID() projectId?: string;
}
