import { Global, Module } from '@nestjs/common';
import { JobsService } from './jobs.service.js';

/** Background jobs (pg-boss, ADR-0007). Global: modules inject `JobsService` and register their queues. */
@Global()
@Module({ providers: [JobsService], exports: [JobsService] })
export class JobsModule {}
