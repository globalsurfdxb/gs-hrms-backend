import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../../core/auth/auth-user.js';
import { CurrentUser } from '../../../core/auth/current-user.decorator.js';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { RequirePermission } from '../../../core/iam/access.decorators.js';
import { PERMISSIONS } from '../../../core/iam/permission-catalog.js';
import { MailOutboxService } from '../application/mail-outbox.service.js';
import { ComposeMailDto, ListMailQuery, SendDraftDto, SkipDraftDto } from './dto/mail.dto.js';
import {
  MailMessageListResponse,
  MailMessageResponse,
  MailMessagesResponse,
  MailOutboxResponse,
} from './dto/mail.response.js';

const FEATURE = PERMISSIONS.hiring.candidates;
/** Emails leave the building: a person sends at most 30 a minute (the app-wide limit is 300 requests). */
const SENDING = { default: { limit: 30, ttl: 60_000 } };
const SCOPED =
  'Full hiring access sees every email; a recruiter or hiring manager only those of their own jobs’ applications ' +
  '(BR-HIR-022) — another is a 404. Interviewers do not see candidate emails.';

/* Candidate email: the mail log, the outbox ("waiting to send"), a candidate's emails and compose (step 8b). Emails
   go out from a background job; the response shows the email as queued. */
@ApiTags('Hiring · Candidate emails')
@ApiCookieAuth()
@Controller('hiring')
export class MailController {
  constructor(private readonly outbox: MailOutboxService) {}

  @RequirePermission(FEATURE)
  @Get('mail/messages')
  @ApiOperation({
    summary: 'The mail log',
    description:
      'Needs Candidates → View and full hiring access (403 hiring.full_access_required otherwise, M2). Every email ' +
      'to candidates, newest first: drafts, queued, sent, failed and skipped. Private links show as markers such as ' +
      '[offer link]. Kept 24 months (M3).',
  })
  @ApiOkResponse({ type: MailMessageListResponse })
  @ApiErrors(400, 401, 403)
  list(@Query() q: ListMailQuery, @CurrentUser() user: AuthUser) {
    return this.outbox.list(q, user);
  }

  @RequirePermission(FEATURE)
  @Get('mail/outbox')
  @ApiOperation({
    summary: 'Emails waiting to send',
    description:
      `Needs Candidates → View. ${SCOPED} Drafts made by stage emails in ASK mode (or AUTO with a field missing) and ` +
      'emails that failed, oldest first (M1): send, edit and send, or skip each. At most 200; `total` counts all of ' +
      'them, so the page can say when some are not shown.',
  })
  @ApiOkResponse({ type: MailOutboxResponse })
  @ApiErrors(401, 403)
  async waiting(@CurrentUser() user: AuthUser): Promise<MailOutboxResponse> {
    return this.outbox.outbox(user);
  }

  @RequirePermission(FEATURE)
  @Get('mail/messages/:id')
  @ApiOperation({ summary: 'One email', description: `Needs Candidates → View. ${SCOPED}` })
  @ApiOkResponse({ type: MailMessageResponse })
  @ApiErrors(400, 401, 403, 404)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.outbox.message(id, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('mail/messages/:id/send')
  @Throttle(SENDING)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a waiting email',
    description:
      `Needs Candidates → Edit. ${SCOPED} Sends a DRAFT — as made, or with your subject / body / CC / BCC (at most 5 ` +
      'each) — or a FAILED email again. Text still holding {{…}} is a 400 mail.missing_fields. Keep markers such as ' +
      '[offer link] where the link should go; an email with a private link goes to the candidate alone — CC / BCC on it is ' +
      'a 400 mail.private_link_copies. 409 mail.not_waiting / mail.changed. At most 30 sends a minute (429).',
  })
  @ApiOkResponse({ type: MailMessageResponse })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  send(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SendDraftDto, @CurrentUser() user: AuthUser) {
    return this.outbox.send(id, dto, user);
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('mail/messages/:id/skip')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Skip a draft',
    description: `Needs Candidates → Edit. ${SCOPED} Nothing is sent; the draft stays in the log as SKIPPED.`,
  })
  @ApiOkResponse({ type: MailMessageResponse })
  @ApiErrors(400, 401, 403, 404, 409)
  skip(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SkipDraftDto, @CurrentUser() user: AuthUser) {
    return this.outbox.skip(id, dto, user);
  }

  @RequirePermission(FEATURE)
  @Get('candidates/:id/emails')
  @ApiOperation({
    summary: 'A candidate’s emails',
    description: `Needs Candidates → View. ${SCOPED} The profile’s Emails card, newest first (at most 100).`,
  })
  @ApiOkResponse({ type: MailMessagesResponse })
  @ApiErrors(400, 401, 403, 404)
  async forCandidate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<MailMessagesResponse> {
    return { items: await this.outbox.forCandidate(id, user) };
  }

  @RequirePermission(FEATURE, 'edit')
  @Post('candidates/:id/emails')
  @Throttle(SENDING)
  @ApiOperation({
    summary: 'Email a candidate',
    description:
      `Needs Candidates → Edit. ${SCOPED} To the candidate’s address; CC / BCC at most 5 each. The {{fields}} in your ` +
      'subject and body are filled by the server from the application (applicationId — needed when you can see more ' +
      'than one); one it cannot fill is a 400 mail.missing_fields. Queued at once, from the sender in the email ' +
      'settings (the signature is not added: write it in the body, as the frontend prefills it). At most 30 a minute (429).',
  })
  @ApiCreatedResponse({ type: MailMessageResponse })
  @ApiErrors(400, 401, 403, 404, 429)
  compose(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ComposeMailDto, @CurrentUser() user: AuthUser) {
    return this.outbox.compose(id, dto, user);
  }
}
