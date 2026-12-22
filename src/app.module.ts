import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { validateEnv, type Env } from './config/env.js';
import { AuditModule } from './core/audit/audit.module.js';
import { AuthModule } from './core/auth/auth.module.js';
import { OriginGuard } from './core/auth/guards/origin.guard.js';
import { SessionGuard } from './core/auth/guards/session.guard.js';
import { CryptoModule } from './core/crypto/crypto.module.js';
import { DatabaseModule } from './core/database/database.module.js';
import { FilesModule } from './core/files/files.module.js';
import { JobsModule } from './core/jobs/jobs.module.js';
import { MailModule } from './core/mail/mail.module.js';
import { PdfModule } from './core/pdf/pdf.module.js';
import { TurnstileModule } from './core/turnstile/turnstile.module.js';
import { HealthController } from './core/health/health.controller.js';
import { IamModule } from './core/iam/iam.module.js';
import { PermissionsGuard } from './core/iam/permissions.guard.js';
import { EmployeesModule } from './modules/employees/employees.public.js';
import { HiringModule } from './modules/hiring/hiring.public.js';
import { OnboardingModule } from './modules/onboarding/onboarding.public.js';
import { OrgModule } from './modules/org/org.public.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          transport: config.get('NODE_ENV', { infer: true }) === 'development' ? { target: 'pino-pretty' } : undefined,
          // Never log credentials or session tokens. The candidate and joiner link tokens travel in X-Offer-Token,
          // X-Docs-Token, X-Feedback-Token and X-Joining-Token, and the Referer of a call from their page
          // (/offer/respond/<token>, /offer/documents/<token>, /feedback/<token>, /onboarding/form/<token>) carries them
          // too (security.md §5).
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.headers["x-offer-token"]',
            'req.headers["x-docs-token"]',
            'req.headers["x-feedback-token"]',
            'req.headers["x-joining-token"]',
            'req.headers["x-hrms-proxy-secret"]',
            'req.headers.referer',
            'res.headers["set-cookie"]',
          ],
          autoLogging: { ignore: (req) => req.url?.startsWith('/api/health') ?? false },
        },
      }),
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),

    // Core — shared infrastructure. Never imports from src/modules.
    DatabaseModule,
    CryptoModule,
    AuditModule,
    AuthModule,
    IamModule,
    FilesModule,
    PdfModule,
    TurnstileModule,
    JobsModule,
    MailModule,
    // In-process domain events (D8): a module publishes, others listen, without importing each other's internals.
    EventEmitterModule.forRoot(),

    // Business modules — import each through its *.public.ts file.
    OrgModule,
    EmployeesModule,
    HiringModule,
    OnboardingModule,
  ],
  controllers: [HealthController],
  providers: [
    // Global guards run in this order: rate limit → CSRF origin check → session → access rule (deny by default).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: OriginGuard },
    { provide: APP_GUARD, useExisting: SessionGuard },
    { provide: APP_GUARD, useExisting: PermissionsGuard },
  ],
})
export class AppModule {}
