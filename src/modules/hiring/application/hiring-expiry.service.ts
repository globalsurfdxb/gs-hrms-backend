import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SYSTEM_ACTOR } from '../../../core/audit/audit.service.js';
import { JobsService as BackgroundJobs } from '../../../core/jobs/jobs.service.js';
import { dayOf, todayIn } from '../../../shared/time/calendar-day.js';
import { jobClosingPassed, jobHistory } from '../domain/job.rules.js';
import { offerExpired } from '../domain/offer.rules.js';
import { JobsRepository, NO_OFFER_OUT } from '../infrastructure/jobs.repository.js';
import { OffersRepository } from '../infrastructure/offers.repository.js';
import { MailOutboxService } from './mail-outbox.service.js';

const QUEUE = 'hiring.expiry';

export interface ExpiryRun {
  offersExpired: number;
  jobsClosed: number;
}

/* Q2 + Q15 (decided 2026-12-07): every hour the system marks SENT offers EXPIRED once their expiry date has passed
   (BR-HIR-050) and closes OPEN / ON_HOLD jobs once their closing date has passed (BR-HIR-051), each in its location's
   own calendar. Hourly rather than nightly, so every location is handled soon after its own midnight. Offers go first:
   a job with an offer still SENT is left open (accepting needs an open job, D7) and closes on a later run.

   Each record changes in its own transaction with its timeline / History line and an audit row (actor: the system),
   guarded by updatedAt — a record someone changed meanwhile is skipped and looked at again on the next run. The run is
   idempotent: what it already changed no longer matches. Job data is empty; nothing personal is logged. */
@Injectable()
export class HiringExpiryService implements OnModuleInit {
  private readonly log = new Logger(HiringExpiryService.name);

  constructor(
    private readonly offers: OffersRepository,
    private readonly jobs: JobsRepository,
    private readonly mail: MailOutboxService,
    private readonly background: BackgroundJobs,
  ) {}

  onModuleInit(): void {
    this.background.register(QUEUE, () => this.run().then(() => undefined), { retryLimit: 2 });
    this.background.scheduleDaily(QUEUE, '5 * * * *');
  }

  async run(now = new Date()): Promise<ExpiryRun> {
    const offersExpired = await this.expireOffers(now);
    const jobsClosed = await this.closeJobs(now);
    if (offersExpired || jobsClosed) this.log.log({ offersExpired, jobsClosed }, 'Hiring expiry run');
    return { offersExpired, jobsClosed };
  }

  /** BR-HIR-050: SENT → EXPIRED. The link stays known (the candidate reads "expired"); emails still waiting with the
      offer link are skipped, as when HR withdraws the link. */
  private async expireOffers(now: Date): Promise<number> {
    let done = 0;
    for (const o of await this.offers.dueForExpiry(now)) {
      const expiryDay = dayOf(o.expiryDate);
      if (!offerExpired({ status: o.status, expiryDay }, todayIn(o.location.timezone, now))) continue;
      try {
        await this.offers.change(
          o,
          {
            to: 'EXPIRED',
            data: {},
            event: `Expired: no answer by ${expiryDay}`,
            audit: { action: 'offer.expired', after: { expiryDate: expiryDay } },
          },
          SYSTEM_ACTOR,
        );
        done++;
      } catch (err) {
        this.log.warn({ ...errorInfo(err), offerId: o.id }, 'Offer not expired this run');
        continue;
      }
      await this.mail.offerLinkWithdrawn(o.application.id, SYSTEM_ACTOR);
    }
    return done;
  }

  /** BR-HIR-051: OPEN / ON_HOLD → CLOSED with a History line. Candidates stay where they are, as when HR closes it. */
  private async closeJobs(now: Date): Promise<number> {
    let done = 0;
    for (const j of await this.jobs.dueForClosing(now)) {
      const closingDay = dayOf(j.closingDate);
      const today = todayIn(j.requisition.location.timezone, now);
      if (!jobClosingPassed({ status: j.status, closingDay }, today)) continue;
      try {
        await this.jobs.change(
          j,
          { status: 'CLOSED' },
          jobHistory.autoClosed(j.status, closingDay),
          {
            action: 'job.auto_closed',
            before: { status: j.status },
            after: { status: 'CLOSED', closingDate: closingDay },
          },
          SYSTEM_ACTOR,
          undefined,
          // Checked again in the write itself: an offer sent since the read keeps the job open (D7).
          NO_OFFER_OUT,
        );
        done++;
      } catch (err) {
        this.log.warn({ ...errorInfo(err), jobId: j.id }, 'Job not closed this run');
      }
    }
    return done;
  }
}

/** What may be logged about an error: its kind, never its message (a database error can repeat the data it got). */
function errorInfo(err: unknown) {
  const e = err as { name?: string; code?: string };
  return { error: e?.name ?? 'Error', code: e?.code ?? null };
}
