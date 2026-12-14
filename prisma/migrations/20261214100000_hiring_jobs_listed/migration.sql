-- Q29 B1 (BR-HIR-067): a job is shown on the public careers page while it is listed, OPEN and before its closing
-- date. Existing jobs start unlisted, so nothing becomes public until HR turns it on (D3).
ALTER TABLE "jobs" ADD COLUMN "listed" BOOLEAN NOT NULL DEFAULT false;

-- The careers page reads only open, listed jobs.
CREATE INDEX "jobs_careers_idx" ON "jobs" ("closing_date") WHERE "status" = 'OPEN' AND "listed";
