-- Job distribution B3 (JOB_DISTRIBUTION_PLAN.md D10, D11, decided 2026-12-14; BR-HIR-070): a record of where each job is
-- posted on the job boards, by hand — the HRMS sends nothing to a board. While the job is not OPEN a LIVE posting is a
-- take-down reminder until it is marked removed. Corrected while LIVE; never deleted (a mistake is removed as MISTAKE).

-- CreateEnum
CREATE TYPE "job_posting_board" AS ENUM ('LINKEDIN', 'NAUKRI', 'BAYT', 'INDEED', 'OTHER');

-- CreateEnum
CREATE TYPE "job_posting_status" AS ENUM ('LIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "job_posting_removal" AS ENUM ('TAKEN_DOWN', 'MISTAKE');

-- CreateTable
CREATE TABLE "job_postings" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "board" "job_posting_board" NOT NULL,
    "board_name" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL,
    "posted_on" DATE NOT NULL,
    "status" "job_posting_status" NOT NULL DEFAULT 'LIVE',
    "removed_on" DATE,
    "removed_reason" "job_posting_removal",
    "removed_by_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "job_postings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_postings_job_id_status_idx" ON "job_postings"("job_id", "status");

-- CreateIndex
CREATE INDEX "job_postings_status_idx" ON "job_postings"("status");

-- CreateIndex
CREATE INDEX "job_postings_created_by_id_idx" ON "job_postings"("created_by_id");

-- CreateIndex
CREATE INDEX "job_postings_removed_by_id_idx" ON "job_postings"("removed_by_id");

-- AddForeignKey
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: what a posting may hold.
ALTER TABLE "job_postings"
  ADD CONSTRAINT "job_postings_board_name_check" CHECK (
    ("board" = 'OTHER' AND char_length(btrim("board_name")) BETWEEN 2 AND 60)
    OR ("board" <> 'OTHER' AND "board_name" = '')
  ),
  ADD CONSTRAINT "job_postings_url_check" CHECK ("url" ~ '^https?://' AND char_length("url") <= 2048),
  ADD CONSTRAINT "job_postings_removed_check" CHECK (
    ("status" = 'LIVE' AND "removed_on" IS NULL AND "removed_reason" IS NULL AND "removed_by_id" IS NULL)
    OR ("status" = 'REMOVED' AND "removed_on" IS NOT NULL AND "removed_reason" IS NOT NULL AND "removed_by_id" IS NOT NULL
        AND "removed_on" >= "posted_on")
  );

-- Hand-written: never deleted, and a removed posting is final (repost = a new record).
CREATE FUNCTION "job_postings_keep"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'job_postings rows are never deleted';
  END IF;
  IF OLD."status" = 'REMOVED' THEN
    RAISE EXCEPTION 'a removed job posting cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "job_postings_keep" BEFORE UPDATE OR DELETE ON "job_postings"
  FOR EACH ROW EXECUTE FUNCTION "job_postings_keep"();
