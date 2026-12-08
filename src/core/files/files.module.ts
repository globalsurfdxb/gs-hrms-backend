import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { DropboxStorageProvider } from './infrastructure/dropbox-storage.provider.js';
import {
  FILE_STORES,
  FileStores,
  type FileStorageProvider,
  type StorageProviderName,
} from './infrastructure/file-storage.js';
import { LocalDiskStorageProvider } from './infrastructure/local-disk-storage.provider.js';
import { FilesRepository } from './infrastructure/files.repository.js';
import { FilesController } from './api/files.controller.js';
import { FilesService } from './application/files.service.js';
import { ModuleFilesService } from './application/module-files.service.js';

const CURRENT: Record<Env['FILE_STORAGE_PROVIDER'], StorageProviderName | null> = {
  disabled: null,
  dropbox: 'DROPBOX',
  local: 'LOCAL',
};

/** Every store that can be reached, so a file stays readable from the store it was written to. */
function fileStores(config: ConfigService<Env, true>): FileStores {
  const stores: Partial<Record<StorageProviderName, FileStorageProvider>> = {};
  const dropbox = (['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN'] as const).every((key) =>
    config.get(key, { infer: true }),
  );
  if (dropbox) stores.DROPBOX = new DropboxStorageProvider(config);
  if (config.get('NODE_ENV', { infer: true }) !== 'production')
    stores.LOCAL = new LocalDiskStorageProvider(config.get('FILE_LOCAL_DIR', { infer: true }));
  return new FileStores(stores, CURRENT[config.get('FILE_STORAGE_PROVIDER', { infer: true })]);
}

/** Employee files (`/api/files`) and, for modules, `ModuleFilesService` (their own files, served by their routes). */
@Module({
  controllers: [FilesController],
  providers: [
    FilesService,
    ModuleFilesService,
    FilesRepository,
    { provide: FILE_STORES, inject: [ConfigService], useFactory: fileStores },
  ],
  exports: [ModuleFilesService],
})
export class FilesModule {}
