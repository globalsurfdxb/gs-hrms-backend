import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, Post, Put } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { MailTemplatesService } from '../application/mail-templates.service.js';
import { RULE_KEYS, type RuleKey } from '../domain/mail-templates.js';
import { PreviewMailTemplateDto, SaveMailSettingsDto, SaveMailTemplateDto, SetMailRuleDto } from './dto/mail.dto.js';
import {
  MailPreviewResponse,
  MailRuleResponse,
  MailSettingsResponse,
  MailTemplateListResponse,
  MailTemplateResponse,
} from './dto/mail.response.js';

const FEATURE = PERMISSIONS.hiring.offers;
/** Q3 interim (as letter templates): Offers + full hiring access until the frontend has `hiring:operations:settings`. */
const WHO =
  'Full hiring access (Super Admin, HR, Talent Acquisition Manager) — a Recruiter or Team Lead gets 403 ' +
  'hiring.full_access_required.';

/* Hiring → Operations: email templates, stage emails and the sender (step 8b, frontend app/hiring/operations/**). */
@ApiTags('Hiring · Email templates and settings')
@ApiCookieAuth()
@Controller('hiring/mail')
export class MailSettingsController {
  constructor(private readonly templates: MailTemplatesService) {}

  @RequirePermission(FEATURE)
  @Get('templates')
  @ApiOperation({
    summary: 'Email templates',
    description:
      `Needs Offers → View and ${WHO} Every template — the 15 built-ins (editable, resettable, never deleted) and ` +
      'your own — with the stage emails that send each. Also the merge fields (private links show as markers such as ' +
      '[offer link] in the log), the categories and the attachment labels.',
  })
  @ApiOkResponse({ type: MailTemplateListResponse })
  @ApiErrors(401, 403)
  list(@CurrentUser() user: AuthUser) {
    return this.templates.templates(user);
  }

  @RequirePermission(FEATURE)
  @Get('templates/:id')
  @ApiOperation({ summary: 'One email template', description: `Needs Offers → View and ${WHO}` })
  @ApiParam({ name: 'id', example: 'tpl-offer' })
  @ApiOkResponse({ type: MailTemplateResponse })
  @ApiErrors(401, 403, 404)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.templates.template(id, user);
  }

  @RequirePermission(FEATURE, 'add')
  @Post('templates')
  @ApiOperation({
    summary: 'Add an email template',
    description:
      `Needs Offers → Add and ${WHO} Plain text with {{fields}} (BR-HIR-036): a field the system cannot fill is a 400 ` +
      'mail_template.unknown_fields (listed in details.fields); the subject is one line; the name is unique ignoring ' +
      'case (409 mail_template.name_taken).',
  })
  @ApiCreatedResponse({ type: MailTemplateResponse })
  @ApiErrors(400, 401, 403, 409)
  create(@Body() dto: SaveMailTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.create(dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put('templates/:id')
  @ApiOperation({
    summary: 'Change an email template',
    description:
      `Needs Offers → Edit and ${WHO} Same checks as adding. A built-in stays a built-in (Reset brings back its ` +
      'default). Emails already made keep their text. Send the updatedAt you read — a concurrent change is a 409.',
  })
  @ApiParam({ name: 'id', example: 'tpl-offer' })
  @ApiOkResponse({ type: MailTemplateResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  update(@Param('id') id: string, @Body() dto: SaveMailTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.update(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('templates/:id/reset')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reset a built-in template',
    description:
      `Needs Offers → Edit and ${WHO} Back to the default text, which it follows again. 409 ` +
      'mail_template.not_built_in for your own templates, mail_template.not_edited when it already has the default.',
  })
  @ApiParam({ name: 'id', example: 'tpl-offer' })
  @ApiOkResponse({ type: MailTemplateResponse })
  @ApiErrors(401, 403, 404, 409)
  reset(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.templates.reset(id, user);
  }

  @RequirePermission(FEATURE, 'delete')
  @Delete('templates/:id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete an email template',
    description:
      `Needs Offers → Delete and ${WHO} (the Talent Acquisition Manager has no delete). Built-ins cannot be deleted ` +
      '(409 mail_template.built_in); nor a template a stage email sends (409 mail_template.in_use, details.rules). ' +
      'Stage emails that are off lose it; emails already sent keep its name.',
  })
  @ApiParam({ name: 'id', example: 'tpl-0199f3a2-7c1e-7b40-9a55-2f6c7e9d1a10' })
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiErrors(401, 403, 404, 409)
  async remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    await this.templates.remove(id, user);
  }

  @RequirePermission(FEATURE)
  @Post('templates/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview an email template',
    description:
      `Needs Offers → View and ${WHO} A saved template (templateId) or unsaved text (subject + body), filled with ` +
      'sample values and the signature: the plain text and the HTML that would be sent. Nothing is saved or sent.',
  })
  @ApiOkResponse({ type: MailPreviewResponse })
  @ApiErrors(400, 401, 403, 404)
  preview(@Body() dto: PreviewMailTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.preview(dto, user);
  }

  @RequirePermission(FEATURE)
  @Get('rules')
  @ApiOperation({
    summary: 'Stage emails',
    description:
      `Needs Offers → View and ${WHO} The 10 events that can email the candidate, each with its template and mode: ` +
      'ASK (a draft waits in the outbox for HR to send, edit or skip), AUTO (sent at once; a draft if a field is ' +
      'missing) or OFF. Warnings when a template needs values the event does not have.',
  })
  @ApiOkResponse({ type: [MailRuleResponse] })
  @ApiErrors(401, 403)
  rules(@CurrentUser() user: AuthUser) {
    return this.templates.rules(user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put('rules/:key')
  @ApiOperation({
    summary: 'Change a stage email',
    description:
      `Needs Offers → Edit and ${WHO} Choose the template and mode (BR-HIR-038). ASK or AUTO needs a template (400 ` +
      'mail_rule.template_required). A mismatch between template and event is only a warning.',
  })
  @ApiParam({ name: 'key', enum: RULE_KEYS })
  @ApiOkResponse({ type: MailRuleResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  setRule(
    @Param('key', new ParseEnumPipe(Object.fromEntries(RULE_KEYS.map((k) => [k, k])))) key: RuleKey,
    @Body() dto: SetMailRuleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.templates.setRule(key, dto, user);
  }

  @RequirePermission(FEATURE)
  @Get('settings')
  @ApiOperation({
    summary: 'Sender, signature and whether sending is set up',
    description:
      `Needs Offers → View and ${WHO} The name and address emails come from, the signature under templated emails, ` +
      'and `sending`: whether a mail account is configured on the server (M4 — Outlook is server configuration, not ' +
      'a screen). Never saved = the defaults.',
  })
  @ApiOkResponse({ type: MailSettingsResponse })
  @ApiErrors(401, 403)
  settings(@CurrentUser() user: AuthUser) {
    return this.templates.settings(user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Put('settings')
  @ApiOperation({
    summary: 'Save the sender and signature',
    description:
      `Needs Offers → Edit and ${WHO} The address must be one the mail account may send from. Emails already made ` +
      'keep their sender. Send the updatedAt you read — a concurrent change is 409 mail_settings.changed.',
  })
  @ApiOkResponse({ type: MailSettingsResponse })
  @ApiErrors(400, 401, 403, 409)
  saveSettings(@Body() dto: SaveMailSettingsDto, @CurrentUser() user: AuthUser) {
    return this.templates.saveSettings(dto, user);
  }
}
