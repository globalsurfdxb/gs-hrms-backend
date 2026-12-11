-- Candidate interview feedback, PR B3 (decided 2026-12-11, INTERVIEW_FEEDBACK_PLAN.md): one feedback request per
-- completed interview whose job asks for one (BR-HIR-060), the candidate's link (BR-HIR-061) and their answers
-- (BR-HIR-062). Additive only. Written by hand from `prisma migrate diff` (main's schema → this one).
-- CreateEnum
CREATE TYPE "candidate_feedback_status" AS ENUM ('OPEN', 'ANSWERED', 'SKIPPED', 'CLOSED');

-- CreateTable
CREATE TABLE "candidate_feedback_requests" (
    "id" UUID NOT NULL,
    "interview_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "status" "candidate_feedback_status" NOT NULL DEFAULT 'OPEN',
    "link_token_hash" TEXT,
    "link_issued_at" TIMESTAMPTZ(3) NOT NULL,
    "resend_count" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMPTZ(3),
    "submitted_at" TIMESTAMPTZ(3),
    "remarks" VARCHAR(1000),
    "remarks_cleared_at" TIMESTAMPTZ(3),
    "skipped_by_id" UUID,
    "skipped_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "candidate_feedback_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_feedback_answers" (
    "request_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "choice_id" UUID NOT NULL,

    CONSTRAINT "candidate_feedback_answers_pkey" PRIMARY KEY ("request_id","choice_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_requests_interview_id_key" ON "candidate_feedback_requests"("interview_id");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_requests_link_token_hash_key" ON "candidate_feedback_requests"("link_token_hash");

-- CreateIndex
CREATE INDEX "candidate_feedback_requests_application_id_idx" ON "candidate_feedback_requests"("application_id");

-- CreateIndex
CREATE INDEX "candidate_feedback_requests_version_id_idx" ON "candidate_feedback_requests"("version_id");

-- CreateIndex
CREATE INDEX "candidate_feedback_answers_question_id_choice_id_idx" ON "candidate_feedback_answers"("question_id", "choice_id");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_choices_id_question_id_key" ON "candidate_feedback_choices"("id", "question_id");

-- AddForeignKey
ALTER TABLE "candidate_feedback_requests" ADD CONSTRAINT "candidate_feedback_requests_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_requests" ADD CONSTRAINT "candidate_feedback_requests_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_requests" ADD CONSTRAINT "candidate_feedback_requests_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "candidate_feedback_form_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_requests" ADD CONSTRAINT "candidate_feedback_requests_skipped_by_id_fkey" FOREIGN KEY ("skipped_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_answers" ADD CONSTRAINT "candidate_feedback_answers_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "candidate_feedback_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_answers" ADD CONSTRAINT "candidate_feedback_answers_choice_id_question_id_fkey" FOREIGN KEY ("choice_id", "question_id") REFERENCES "candidate_feedback_choices"("id", "question_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written. The status and its columns agree: a link only while OPEN; ANSWERED has its submission, SKIPPED who
-- skipped it; remarks only on an answered request, and cleared remarks are gone (BR-HIR-065).
ALTER TABLE "candidate_feedback_requests" ADD CONSTRAINT "candidate_feedback_requests_check" CHECK (
  ("status" = 'OPEN') = ("link_token_hash" IS NOT NULL)
  AND ("status" = 'ANSWERED') = ("submitted_at" IS NOT NULL)
  AND ("status" = 'SKIPPED') = ("skipped_at" IS NOT NULL)
  AND ("skipped_at" IS NULL) = ("skipped_by_id" IS NULL)
  AND ("remarks" IS NULL OR "status" = 'ANSWERED')
  AND ("remarks_cleared_at" IS NULL OR "remarks" IS NULL)
  AND "resend_count" >= 0
);

-- The answers are written once, at submit, and never changed or removed.
CREATE FUNCTION "candidate_feedback_answers_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'candidate_feedback_answers is append-only';
END;
$$;
CREATE TRIGGER "candidate_feedback_answers_append_only" BEFORE UPDATE OR DELETE ON "candidate_feedback_answers"
  FOR EACH ROW EXECUTE FUNCTION "candidate_feedback_answers_append_only"();
