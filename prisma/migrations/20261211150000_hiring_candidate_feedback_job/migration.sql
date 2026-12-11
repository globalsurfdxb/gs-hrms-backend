-- Candidate interview feedback, PR B2 (Q28, D1, BR-HIR-059): the feedback form a job asks with, and which interview
-- rounds ask. Additive only. Existing jobs get no form (nothing changes for them until HR picks one) and every round.
-- Written by hand: `prisma migrate dev --create-only` stamps the local time, which sorts before
-- 20261211140000_hiring_candidate_feedback_forms and so cannot see the forms table.

-- AlterTable
ALTER TABLE "jobs" ADD COLUMN     "candidate_feedback_form_id" UUID,
ADD COLUMN     "candidate_feedback_rounds" "interview_round"[] DEFAULT ARRAY['SCREENING_CALL', 'TECHNICAL', 'HR', 'FINAL']::"interview_round"[];

-- CreateIndex
CREATE INDEX "jobs_candidate_feedback_form_id_idx" ON "jobs"("candidate_feedback_form_id");

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_candidate_feedback_form_id_fkey" FOREIGN KEY ("candidate_feedback_form_id") REFERENCES "candidate_feedback_forms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: while a form is set, at least one round asks (D1).
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_candidate_feedback_rounds_check" CHECK (
  "candidate_feedback_form_id" IS NULL
  OR ("candidate_feedback_rounds" IS NOT NULL AND cardinality("candidate_feedback_rounds") >= 1)
);
