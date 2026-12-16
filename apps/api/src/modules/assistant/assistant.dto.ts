import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class AskDto {
  @ApiProperty({ example: 'Which of my leads need a follow-up today?' })
  @IsString()
  @Length(2, 1000)
  question!: string;
}

export class ConversationQuery extends PageQuery {}
