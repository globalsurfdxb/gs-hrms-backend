import { conflict } from '../../../shared/errors/app-error.js';

/* HR's inbox of applications from the careers page (job distribution B2b, BR-HIR-069; JOB_DISTRIBUTION_PLAN.md D5).
   An application is decided once: NEW → ACCEPTED (a candidate on the job) or NEW → DISCARDED. Accepting needs a CV the
   malware scan passed. Pure: no Nest, no Prisma. */

type InboundApplicationStatus = 'NEW' | 'ACCEPTED' | 'DISCARDED';
type FileScanStatus = 'NOT_SCANNED' | 'PENDING' | 'CLEAN' | 'INFECTED';

export interface InboundState {
  status: InboundApplicationStatus;
  scanStatus: FileScanStatus;
}

/** Only a NEW application is accepted or discarded (409 inbound.decided). */
export function assertUndecided(a: Pick<InboundState, 'status'>): void {
  if (a.status !== 'NEW') throw conflict('inbound.decided', 'This application has already been accepted or discarded');
}

/** BR-HIR-069: accepting needs a CV the malware scan passed — while it is checked, wait; an infected one can only be
    discarded. A CV taken without a scan (NOT_SCANNED, BR-HIR-068 accepted risk until the move to Azure (decided 2026-12-15)) may be accepted. */
export function assertCanAccept(a: InboundState): void {
  assertUndecided(a);
  if (a.scanStatus === 'PENDING')
    throw conflict('inbound.cv_pending', 'The CV is still being checked for viruses. Try again in a few minutes');
  if (a.scanStatus === 'INFECTED')
    throw conflict('inbound.cv_infected', 'The CV contained a virus and was deleted. Discard this application');
}

/** The candidate's message becomes the new candidate's first note, marked as theirs. */
export function careersNote(message: string): string | null {
  const text = message.trim();
  return text ? `Message sent with the careers page application:\n\n${text}` : null;
}
