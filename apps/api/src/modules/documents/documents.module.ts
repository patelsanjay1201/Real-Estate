import { Module } from '@nestjs/common';
import { StorageFactory } from '../../infrastructure/storage/storage';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

/** Customer documents: files in object storage, records and review in the database. */
@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, StorageFactory],
})
export class DocumentsModule {}
