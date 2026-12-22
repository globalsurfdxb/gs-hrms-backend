import { Body, Controller, Header, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { NewAccountsService } from '../application/new-accounts.service.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { CreatedAccountResponse } from './dto/created-account.response.js';

/* Sign-in accounts, part 2: making a new person an account (the password routes are in core/auth/password). No frontend
   screen yet — used from Bruno until Microsoft sign-in. */
@ApiTags('Administration · Sign-in accounts')
@ApiCookieAuth()
@Controller('accounts')
export class NewAccountsController {
  constructor(private readonly accounts: NewAccountsService) {}

  @RequirePermission(PERMISSIONS.administration.roles, 'add')
  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Create a sign-in account for a new person',
    description:
      'Needs Roles & Permissions → Add. Creates the employee (next GS-NNN code, ACTIVE at once — no onboarding ' +
      'approval) with the role, work location and organization you choose, and gives them a password: the one you ' +
      'send, or one the server makes and returns once as `generatedPassword` — share it privately. They then sign in ' +
      'on the normal form (POST /api/auth/password-login). You can only give a role whose permissions you hold, and ' +
      'only a Super Admin makes a Super Admin or HR account (403 account.exceeds_own / account.privileged_role). ' +
      '400 request.invalid with field problems (name, a demo …@hrms.local email, unknown role, placement rules as ' +
      'for an employment edit — BR-EMP-002/003) or account.weak_password; 409 employee.email_taken. Audited ' +
      '(employee.created, auth.password_set) without the password. Fill in the rest of the record on the employee ' +
      'pages.',
  })
  @ApiCreatedResponse({ type: CreatedAccountResponse })
  @ApiErrors(400, 401, 403, 409, 429)
  create(@Body() dto: CreateAccountDto, @CurrentUser() user: AuthUser): Promise<CreatedAccountResponse> {
    return this.accounts.create(dto, user);
  }
}
