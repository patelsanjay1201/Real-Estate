import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsUUID, Matches, ValidateIf, ValidateNested } from 'class-validator';

export class RoleLimitDto {
  @ApiProperty() @IsUUID() roleId!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Most the role may approve, in minor units (paise) as a string; null for no limit',
  })
  @ValidateIf((o: RoleLimitDto) => o.maxAmountMinor !== null)
  @Matches(/^(0|[1-9]\d{0,15})$/, { message: 'maxAmountMinor must be a whole number of paise as a string, or null for no limit' })
  maxAmountMinor!: string | null;
}

export class SetApprovalRulesDto {
  /** The full set for this action: roles left out no longer have a limit (they cannot approve). */
  @ApiProperty({ type: [RoleLimitDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RoleLimitDto)
  limits!: RoleLimitDto[];
}
