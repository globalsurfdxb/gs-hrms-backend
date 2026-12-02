import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { DropboxStorageProvider } from './infrastructure/dropbox-storage.provider.js';
import { FILE_STORAGE, type FileStorageProvider } from './infrastructure/file-storage.js';
import { FilesRepository } from './infrastructure/files.repository.js';
import { FilesController } from './api/files.controller.js';
import { FilesService } from './application/files.service.js';
import { AppError } from '../../shared/errors/app-error.js';

class DisabledFileStorage implements FileStorageProvider {
  readonly name = 'DROPBOX' as const;
  async put(): Promise<void> {
    throw new AppError('file.storage_disabled', 'File storage is not configured', 503);
  }
  async get(): Promise<Buffer> {
    throw new AppError('file.storage_disabled', 'File storage is not configured', 503);
  }
  async delete(): Promise<void> {
    throw new AppError('file.storage_disabled', 'File storage is not configured', 503);
  }
}

@Module({
  controllers: [FilesController],
  providers: [
    FilesService,
    FilesRepository,
    {
      provide: FILE_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): FileStorageProvider =>
        config.get('FILE_STORAGE_PROVIDER', { infer: true }) === 'dropbox'
          ? new DropboxStorageProvider(config)
          : new DisabledFileStorage(),
    },
  ],
})
export class FilesModule {}
