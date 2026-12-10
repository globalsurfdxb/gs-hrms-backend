/* D5 (step 5a-ii PR 3): the note to the job's recruiter when a candidate submits their pre-offer documents or says
   they do not want to proceed (frontend pushNotice in lib/hiringDocs.ts submitDocs / declineDocs). Pure.

   An internal email, not a candidate email: it is not in the candidate mail log or outbox, and it carries no document,
   referral or decline text — only who, which job and a link into the HRMS, where the rest is behind sign-in. */

export type DocsNoticeKind = 'submitted' | 'declined';

export interface DocsNoticeFacts {
  candidate: { id: string; name: string };
  job: { code: string; title: string };
  /** Who is told: the job's recruiter, else its Talent Acquisition Manager. */
  to: { name: string; email: string };
  /** Declined only: whether the candidate wrote a reason (the reason itself stays in the HRMS). */
  reasonGiven: boolean;
}

export interface DocsNotice {
  subject: string;
  /** Plain text; the caller escapes it into HTML. */
  body: string;
}

export function docsNotice(kind: DocsNoticeKind, f: DocsNoticeFacts, appOrigin: string): DocsNotice {
  const first = f.to.name.trim().split(/\s+/)[0] ?? '';
  const who = f.candidate.name.trim();
  const job = `${f.job.title} (${f.job.code})`;
  const link = `${appOrigin.replace(/\/+$/, '')}/hiring/candidates/${f.candidate.id}`;
  const lines =
    kind === 'submitted'
      ? [`${who} has sent their pre-offer documents for ${job}. They are ready for you to review.`]
      : [
          `${who} has told us they do not want to proceed with ${job}.`,
          f.reasonGiven
            ? 'They gave a reason; you can read it on the candidate’s Documents panel.'
            : 'They did not give a reason.',
          'Their application is still open: take them out of the pipeline if that is the right next step.',
        ];
  return {
    subject:
      kind === 'submitted' ? `Documents received: ${who}, ${f.job.title}` : `Not proceeding: ${who}, ${f.job.title}`,
    body: [`Hi ${first},`, ...lines, `Open the candidate: ${link}`, 'This is an automatic message from the HRMS.'].join(
      '\n\n',
    ),
  };
}
