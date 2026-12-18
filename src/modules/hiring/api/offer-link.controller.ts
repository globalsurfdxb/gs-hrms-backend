import { Body, Controller, Get, Headers, HttpCode, Ip, Post, Res } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ApiErrors } from '../../../core/http/api-docs.js';
import { Public } from '../../../core/iam/access.decorators.js';
import { OfferLinkService } from '../application/offer-link.service.js';
import { AcceptOfferByLinkDto, DeclineOfferByLinkDto } from './dto/offer-link.dto.js';
import { OfferLinkResponse } from './dto/offer-link.response.js';
import { sendPdf } from './letters.controller.js';

/* The candidate's offer page (step 6b, BR-HIR-014, 034; security.md §5 "Offer response"). Kept by decision Q13
   (2026-12-03): it is where the candidate e-signs. Public on purpose — the candidate has no account; the 256-bit token
   in the X-Offer-Token header is the key (stored hashed, dead once withdrawn, the answer locked once given). Per-IP
   rate limits below; every invalid link is the same 404. Writes still need the HRMS origin (OriginGuard). */

const TOKEN_HEADER = 'x-offer-token';
const READ_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const WRITE_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const WHO =
  'Public — no sign-in. The candidate’s link token (from /offer/respond/<token>) goes in the X-Offer-Token header. ' +
  'An unknown, mistyped or withdrawn link is 404 offer_link.invalid.';

@ApiTags('Hiring · Offer link (candidate, public)')
@ApiHeader({ name: 'X-Offer-Token', required: true, description: 'The token from the candidate’s offer link' })
@Controller('public/offer')
export class OfferLinkController {
  constructor(private readonly link: OfferLinkService) {}

  // Public: the candidate has no account; the hashed 256-bit link token authorises (security.md §5).
  @Public()
  @Throttle(READ_LIMIT)
  @Get()
  @ApiOperation({
    summary: 'Open the offer (candidate)',
    description:
      `${WHO} state OPEN shows the letter (opening is recorded once and audited); EXPIRED after the expiry date in ` +
      'the location’s timezone; ACCEPTED / DECLINED show only the outcome — and, after accepting on the link, until ' +
      'when the signed copy can be downloaded (BR-HIR-034).',
  })
  @ApiOkResponse({ type: OfferLinkResponse })
  @ApiErrors(404, 429)
  open(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string) {
    return this.link.open(token, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(WRITE_LIMIT)
  @Get('letter.pdf')
  @ApiOperation({
    summary: 'Download the offer letter (candidate)',
    description:
      `${WHO} While OPEN: the letter as a PDF; the first download unlocks the answer (BR-HIR-014). After accepting on ` +
      'the link: the signed copy, until the joining date (BR-HIR-034). Otherwise 409 offer_link.expired / ' +
      'offer_link.no_copy. Every download is audited.',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'The PDF', schema: { type: 'string', format: 'binary' } })
  @ApiErrors(404, 409, 429, 502, 503)
  async pdf(@Headers(TOKEN_HEADER) token: string | undefined, @Ip() ip: string, @Res() res: Response) {
    const { pdf, fileName } = await this.link.pdf(token, ip);
    sendPdf(res, pdf, fileName);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(WRITE_LIMIT)
  @Post('accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept the offer with an e-signature (candidate)',
    description:
      `${WHO} BR-HIR-014: only while OPEN (409 offer_link.expired / offer_link.answered) and after downloading the ` +
      'letter (409 offer_link.download_first). The typed name must be the name on the offer — letters only, first and ' +
      'last name, case and accents aside (400 offer_link.name_mismatch, with the reason in words); a signature ' +
      '(PNG — drawn, typed or uploaded, said in `signatureMethod` — checked by content, 400 ' +
      'offer_link.signature_invalid, 413 when too large); `agree` ticked. Accepting ' +
      'hires the candidate and fills a position (BR-HIR-013; 409 offer.job_closed when the job is closed or filled). ' +
      'Audited with the IP address as evidence.',
  })
  @ApiOkResponse({ type: OfferLinkResponse })
  @ApiErrors(400, 403, 404, 409, 413, 429)
  accept(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: AcceptOfferByLinkDto, @Ip() ip: string) {
    return this.link.accept(token, dto, ip);
  }

  // Public: as above — the link token authorises.
  @Public()
  @Throttle(WRITE_LIMIT)
  @Post('decline')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Decline the offer (candidate)',
    description:
      `${WHO} BR-HIR-014: only while OPEN and after downloading the letter; a reason is required. The candidate is ` +
      'taken out of the pipeline as WITHDRAWN "Offer declined". Audited with the IP address.',
  })
  @ApiOkResponse({ type: OfferLinkResponse })
  @ApiErrors(400, 403, 404, 409, 429)
  decline(@Headers(TOKEN_HEADER) token: string | undefined, @Body() dto: DeclineOfferByLinkDto, @Ip() ip: string) {
    return this.link.decline(token, dto, ip);
  }
}
