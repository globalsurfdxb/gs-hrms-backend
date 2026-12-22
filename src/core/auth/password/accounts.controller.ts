import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiErrors } from '../../http/api-docs.js';
import { RequirePermission } from '../../iam/access.decorators.js';
import { PERMISSIONS } from '../../iam/permission-catalog.js';
import type { AuthUser } from '../auth-user.js';
import { CurrentUser } from '../current-user.decorator.js';
import {
  PasswordAccountResponse,
  RemovePasswordResponse,
  SetPasswordDto,
  SetPasswordResponse,
} from './accounts.dto.js';
import { PasswordAccountsService } from './password-accounts.service.js';

const FEATURE = PERMISSIONS.administration.roles;
const WHO =
  'Needs Roles & Permissions → Edit. Only for someone whose role does not exceed yours (403 account.exceeds_own); ' +
  'a Super Admin or HR account only by a Super Admin (403 account.privileged_role); your own always.';

/* Sign-in accounts with a password, until Microsoft sign-in: an admin gives a person a password and shares it with
   them privately; they sign in on the normal form (POST /api/auth/password-login). There is no self-service change or
   reset — an admin sets a new one. Every change is audited (module Security) without the password. */
@ApiTags('Administration · Sign-in accounts')
@ApiCookieAuth()
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: PasswordAccountsService) {}

  @RequirePermission(FEATURE)
  @Get()
  @ApiOperation({
    summary: 'List people who can sign in with a password',
    description:
      'Needs Roles & Permissions → View. Everyone an admin gave a password, by name: when it was set, their last ' +
      'sign-in, and whether 5 wrong passwords have locked it (for 15 minutes — setting a new password unlocks it). ' +
      'The seeded demo accounts are not listed: they use the shared demo password.',
  })
  @ApiOkResponse({ type: [PasswordAccountResponse] })
  @ApiErrors(401, 403)
  list() {
    return this.accounts.list();
  }

  @RequirePermission(FEATURE, 'edit')
  @Post(':employeeCode/password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'employeeCode', example: 'GS-160' })
  @ApiOperation({
    summary: 'Set or reset someone’s sign-in password',
    description:
      `${WHO} Give \`password\` (12–128 characters, not their email — 400 account.weak_password), or leave it out ` +
      'and the server makes one and returns it once as `generatedPassword`. Ends all their sessions (not yours, ' +
      'when it is your own) and clears a lock. The person must be ACTIVE or OFFBOARDING (409 account.not_active); ' +
      'demo accounts keep the shared password (409 account.demo_account).',
  })
  @ApiOkResponse({ type: SetPasswordResponse })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  setPassword(
    @Param('employeeCode') employeeCode: string,
    @Body() dto: SetPasswordDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SetPasswordResponse> {
    return this.accounts.setPassword(employeeCode, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Delete(':employeeCode/password')
  @ApiParam({ name: 'employeeCode', example: 'GS-160' })
  @ApiOperation({
    summary: 'Remove someone’s sign-in password',
    description:
      `${WHO} They can no longer sign in with a password, and all their sessions end (not yours, when it is your ` +
      'own). 404 account.no_password when they have none.',
  })
  @ApiOkResponse({ type: RemovePasswordResponse })
  @ApiErrors(401, 403, 404, 409, 429)
  remove(@Param('employeeCode') employeeCode: string, @CurrentUser() user: AuthUser): Promise<RemovePasswordResponse> {
    return this.accounts.remove(employeeCode, user);
  }
}
