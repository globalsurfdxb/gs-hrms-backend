import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { JoiningFormService } from '../application/joining-form.service.js';
import { SendJoiningFormDto } from './dto/joining-form.dto.js';
import { JoiningFormLinkResponse } from './dto/joining-form.response.js';
import { OnboardingVersionDto } from './dto/onboarding.dto.js';
import { OnboardingResponse } from './dto/onboarding.response.js';

const FEATURE = PERMISSIONS.employee.onboarding;
const OPEN_CASE = 'The case must still be DRAFT or SENT_BACK (409 onboarding.not_editable).';

/* HR's side of the joining form (O2, BR-ONB-002/003/004/023). The joiner's side is public: joining-form-link.controller.ts.
   The form's state is in the case response (`joiningForm`, `viewer.sendJoiningForm` / `importJoiningForm`). */
@ApiTags('Onboarding')
@ApiCookieAuth()
@Controller('onboarding/:id/joining-form')
export class JoiningFormController {
  constructor(private readonly forms: JoiningFormService) {}

  @RequirePermission(FEATURE, 'edit')
  @Post()
  @ApiOperation({
    summary: 'Make the joining form link',
    description:
      'Needs Onboarding → Edit and Identity & bank → View — the page shows the joiner’s identity and bank answers ' +
      `(403 onboarding.identity_bank_required). ${OPEN_CASE} The joiner fills in their own personal, identity, bank, emergency, ` +
      'education, experience and family details on the link, without signing in. `dueDate` (complete by) is today or ' +
      'later in the work location and never after the joining date (400 joining_form.due_date); the link works until ' +
      'the due date + 7 days, at most the joining date (`joiningForm.lastDay`). Calling it again makes a new link: the ' +
      'old one stops working and the answers stay. Refused once the joiner has submitted (409 joining_form.submitted). ' +
      '`linkUrl` is returned only here (only its hash is kept) — copy it now or send it with the joining email.',
  })
  @ApiCreatedResponse({ type: JoiningFormLinkResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  makeLink(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SendJoiningFormDto, @CurrentUser() user: AuthUser) {
    return this.forms.makeLink(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('revoke')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Stop the joining form link',
    description:
      `Needs Onboarding → Edit. ${OPEN_CASE} The link stops working at once (the joiner sees "not valid"); the answers ` +
      'stay and a new link can be made. Only a link not yet submitted (409 joining_form.not_open).',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(401, 403, 404, 409)
  revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.forms.revoke(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('import')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Fill the case from the submitted joining form',
    description:
      `Needs Onboarding → Edit and Identity & bank → Edit (403 onboarding.identity_bank_required). ${OPEN_CASE} ` +
      'Only once the joiner has submitted (409 joining_form.not_submitted). Every value the joiner gave replaces the ' +
      'case’s; what they left empty keeps the case’s value; their emergency, education, experience and family rows ' +
      'replace the case’s when they gave any. Employment, salary, documents and settings never change. Send the ' +
      '`updatedAt` you read (409 onboarding.changed). It can be repeated. Whoever imports counts as having entered ' +
      'that data: they may not approve the case (BR-ONB-014).',
  })
  @ApiOkResponse({ type: OnboardingResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  importInto(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OnboardingVersionDto, @CurrentUser() user: AuthUser) {
    return this.forms.importInto(id, dto, user);
  }
}
