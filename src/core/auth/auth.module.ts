import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { OriginGuard } from './guards/origin.guard.js';
import { SessionGuard } from './guards/session.guard.js';
import { IdentityRepository } from './identity.repository.js';
import { AccountsController } from './password/accounts.controller.js';
import { PasswordAccountsService } from './password/password-accounts.service.js';
import { PasswordCredentialRepository } from './password/password-credential.repository.js';
import { EntraProvider } from './providers/entra.provider.js';
import { SessionRepository } from './session/session.repository.js';
import { SessionService } from './session/session.service.js';

@Module({
  controllers: [AuthController, AccountsController],
  providers: [
    AuthService,
    EntraProvider,
    IdentityRepository,
    PasswordCredentialRepository,
    PasswordAccountsService,
    SessionRepository,
    SessionService,
    SessionGuard,
    OriginGuard,
  ],
  // PasswordAccountsService: for the employees module's POST /api/accounts (a new account gets its password there).
  exports: [SessionService, SessionGuard, OriginGuard, PasswordAccountsService],
})
export class AuthModule {}
