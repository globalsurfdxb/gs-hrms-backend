import { Body, Controller, Get, Headers, HttpCode, Ip, Post } from '@nestjs/common';
import { ApiHeader, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { CandidateFeedbackLinkService } from '../application/candidate-feedback-link.service.js';
import { SubmitFeedbackDto } from './dto/candidate-feedback-request.dto.js';
import { FeedbackLinkResponse } from './dto/candidate-feedback-request.response.js';

/* The candidate's interview feedback page (Q28 B3, BR-HIR-061/062; security.md §5 "Feedback link"). Public on purpose
   (D7, decided 2026-12-11, as the offer and documents links): the candidate has no account; the 256-bit token in the
   X-Feedback-Token header is the key (stored hashed, replaced on resend, dead once answered, skipped, expired or
   closed). Per-IP rate limits below; no bot check (the token is the key); every invalid link is the same 404. The
   submit still needs the HRMS origin (OriginGuard). */

const TOKEN_HEADER = 'x-feedback-token';
const READ_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const SUBMIT_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const WHO =
  'Public — no sign-in. The candidate’s link token (from /feedback/<token>) goes in the X-Feedback-Token header. An ' +
  'unknown, replaced, answered, skipped, expired or closed link is 404 feedback_link.invalid.';

@ApiTags('Hiring · Feedback link (candidate, public)')
@ApiHeader({ name: 'X-Feedback-Token', required: true, description: 'The token from the candidate’s feedback link' })
@Controller('public/candidate-feedback')
export class CandidateFeedbackLinkController {
  constructor(private readonly link: CandidateFeedbackLinkService) {}

  // Public: the candidate has no account; the hashed 256-bit link token authorises (security.md §5, D7).
  @Public()
  @Throttle(READ_LIMIT)
  @Get()
  @ApiOperation({
    summary: 'Open the feedback page (candidate)',
    description:
      `${WHO} The company, job title, interview round and local date, the link’s last day, the questions and the ` +
      'final remarks box. Never the panel, the stage or anything about the candidate. Every open is audited with the IP.',
  })
  @ApiOkResponse({ type: FeedbackLinkResponse })
  @ApiErrors(404, 429)
  open(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string) {
    return this.link.open(token, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post()
  @HttpCode(204)
  @ApiOperation({
    summary: 'Send the feedback (candidate)',
    description:
      `${WHO} BR-HIR-062: once. Every required question answered, one pick for a single choice, a multiple choice ` +
      'within its min / max, only the question’s own choices — otherwise 400 feedback_link.invalid_answers with ' +
      '`details.questions` ({ questionId, problem }). Remarks are plain text, at most 1,000 characters. The link stops ' +
      'working afterwards. Audited with the IP and the question ids, never the answers or remarks.',
  })
  @ApiNoContentResponse({ description: 'Thank you — the feedback was saved' })
  @ApiErrors(400, 403, 404, 429)
  async submit(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Body() dto: SubmitFeedbackDto,
    @Ip() ip: string,
  ): Promise<void> {
    await this.link.submit(token, dto, ip);
  }
}
