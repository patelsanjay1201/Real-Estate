import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class NotificationQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Only notices not yet read' }) @IsOptional() @IsIn(['true', 'false']) unread?: 'true' | 'false';
}
