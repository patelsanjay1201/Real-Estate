import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class RequestCodeDto {
  @ApiProperty({ example: 'demo', description: "The developer's organization, as in the portal link" })
  @Transform(lower)
  @IsString()
  @Length(2, 63)
  organization!: string;

  @ApiProperty() @Transform(lower) @IsEmail() @MaxLength(254) email!: string;
}

export class VerifyCodeDto extends RequestCodeDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/, { message: 'code must be the 6 digits from the email' })
  code!: string;
}

export class GrantPortalDto {
  @ApiPropertyOptional({ description: "Defaults to the contact's email" })
  @IsOptional()
  @Transform(lower)
  @IsEmail()
  @MaxLength(254)
  email?: string;
}
