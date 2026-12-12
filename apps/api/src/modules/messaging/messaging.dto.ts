import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class SendMessageDto {
  /** WhatsApp allows up to 4096 characters of text. */
  @ApiProperty({ example: 'Hello! Yes, the 2BHK on the 7th floor is available. When would you like to visit?', maxLength: 4096 })
  @IsString()
  @Length(1, 4096)
  text!: string;
}

export class MessageQuery extends PageQuery {}
