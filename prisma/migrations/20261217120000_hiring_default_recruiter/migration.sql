-- Hand-written, data only (BR-HIR-073, decided 2026-12-17): a job handed to the Talent Acquisition Manager has them
-- as its recruiter until they choose another. Jobs still waiting for a recruiter get their TA Manager now, each with
-- a History line (job_events is append-only: insert only). No schema change; jobs.recruiter_id stays nullable and
-- jobs_recruiter_or_ta_manager_chk stays as it is.
WITH defaulted AS (
  UPDATE "jobs" AS j
  SET "recruiter_id" = j."ta_manager_id", "updated_at" = now()
  FROM "employees" AS e
  WHERE j."recruiter_id" IS NULL AND j."ta_manager_id" = e."id"
  RETURNING j."id", e."full_name"
)
INSERT INTO "job_events" ("id", "job_id", "at", "actor_id", "actor_label", "text")
SELECT gen_random_uuid(), d."id", now(), NULL, 'system',
       d."full_name" || ' is the recruiter (Talent Acquisition Manager, by default)'
FROM defaulted AS d;
