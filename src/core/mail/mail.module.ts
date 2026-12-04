import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service.js';

/** Outgoing email (SMTP now, Microsoft Graph later). Global: modules inject `MailService`; send from a job. */
@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
