-- Candidate interview feedback, PR B4 (INTERVIEW_FEEDBACK_PLAN.md, BR-HIR-064): the feedback emails as stage-email rule
-- keys and mail triggers, the link from a feedback email to its request (waiting ones are replaced per request, not per
-- application) and when the reminder was made. Additive only. PostgreSQL 12+ allows several ADD VALUE in one
-- migration; the new values are used only by the next migration (a value cannot be used in the transaction that added
-- it).

-- AlterEnum
ALTER TYPE "mail_rule_key" ADD VALUE 'FEEDBACK_REQUESTED';
ALTER TYPE "mail_rule_key" ADD VALUE 'FEEDBACK_REMINDER';

-- AlterEnum
ALTER TYPE "mail_trigger" ADD VALUE 'FEEDBACK_REQUESTED';
ALTER TYPE "mail_trigger" ADD VALUE 'FEEDBACK_REMINDER';

-- AlterTable
ALTER TABLE "mail_messages" ADD COLUMN     "candidate_feedback_request_id" UUID;

-- AlterTable
ALTER TABLE "candidate_feedback_requests" ADD COLUMN     "reminder_mail_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "mail_messages_candidate_feedback_request_id_idx" ON "mail_messages"("candidate_feedback_request_id");

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_candidate_feedback_request_id_fkey" FOREIGN KEY ("candidate_feedback_request_id") REFERENCES "candidate_feedback_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
