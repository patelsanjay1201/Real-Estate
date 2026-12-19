import { Module } from '@nestjs/common';
import { MalwareScannerFactory } from '../../infrastructure/malware/malware-scanner';
import { StorageFactory } from '../../infrastructure/storage/storage';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

/** Customer documents: files in object storage, records and review in the database. */
@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, StorageFactory, MalwareScannerFactory],
})
export class DocumentsModule {}
