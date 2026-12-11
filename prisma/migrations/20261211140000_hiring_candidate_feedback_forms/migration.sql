-- Candidate interview feedback, PR B1 (decided 2026-12-11, INTERVIEW_FEEDBACK_PLAN.md): the library of feedback forms
-- and their versions (BR-HIR-057/058). Additive only; `prisma migrate diff` also proposes dropping
-- letter_templates_slot_version_desc_idx (a hand-made index) — it is kept.

-- CreateEnum
CREATE TYPE "candidate_feedback_question_type" AS ENUM ('SINGLE_CHOICE', 'MULTI_CHOICE');

-- CreateTable
CREATE TABLE "candidate_feedback_forms" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "candidate_feedback_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_feedback_form_versions" (
    "id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "remarks_label" VARCHAR(100) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_feedback_form_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_feedback_questions" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" VARCHAR(200) NOT NULL,
    "type" "candidate_feedback_question_type" NOT NULL,
    "required" BOOLEAN NOT NULL,
    "min_picks" INTEGER,
    "max_picks" INTEGER,

    CONSTRAINT "candidate_feedback_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_feedback_choices" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" VARCHAR(100) NOT NULL,

    CONSTRAINT "candidate_feedback_choices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_form_versions_form_id_version_key" ON "candidate_feedback_form_versions"("form_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_questions_version_id_position_key" ON "candidate_feedback_questions"("version_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_feedback_choices_question_id_position_key" ON "candidate_feedback_choices"("question_id", "position");

-- AddForeignKey
ALTER TABLE "candidate_feedback_forms" ADD CONSTRAINT "candidate_feedback_forms_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_forms" ADD CONSTRAINT "candidate_feedback_forms_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_form_versions" ADD CONSTRAINT "candidate_feedback_form_versions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "candidate_feedback_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_form_versions" ADD CONSTRAINT "candidate_feedback_form_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_questions" ADD CONSTRAINT "candidate_feedback_questions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "candidate_feedback_form_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_feedback_choices" ADD CONSTRAINT "candidate_feedback_choices_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "candidate_feedback_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written. One name per form, ignoring case; at most one default, and the default is never archived.
CREATE UNIQUE INDEX "candidate_feedback_forms_name_lower_key" ON "candidate_feedback_forms" (lower("name"));
CREATE UNIQUE INDEX "candidate_feedback_forms_one_default_key" ON "candidate_feedback_forms" ("is_default") WHERE "is_default";
ALTER TABLE "candidate_feedback_forms" ADD CONSTRAINT "candidate_feedback_forms_check" CHECK (
  length(trim("name")) >= 3 AND NOT ("is_default" AND "archived_at" IS NOT NULL)
);
ALTER TABLE "candidate_feedback_form_versions" ADD CONSTRAINT "candidate_feedback_form_versions_check" CHECK (
  "version" > 0 AND length(trim("remarks_label")) >= 3
);
-- Picks only for multiple choice: 1 <= min <= max (the number of choices is checked by the API).
ALTER TABLE "candidate_feedback_questions" ADD CONSTRAINT "candidate_feedback_questions_check" CHECK (
  "position" >= 0 AND length(trim("text")) >= 3
  AND ("type" = 'MULTI_CHOICE' OR ("min_picks" IS NULL AND "max_picks" IS NULL))
  AND ("min_picks" IS NULL OR "min_picks" >= 1)
  AND ("max_picks" IS NULL OR "max_picks" >= 1)
  AND ("min_picks" IS NULL OR "max_picks" IS NULL OR "min_picks" <= "max_picks")
);
ALTER TABLE "candidate_feedback_choices" ADD CONSTRAINT "candidate_feedback_choices_check" CHECK (
  "position" >= 0 AND length(trim("text")) >= 1
);

-- Versions, questions and choices are never changed (BR-HIR-058): a save writes a new version. They are removed only
-- with their form (cascade), which the API allows only for a form nothing uses; from B3 the feedback requests point
-- at a version with ON DELETE RESTRICT, so a version that was ever sent cannot go.
CREATE FUNCTION "candidate_feedback_no_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is never changed: save a new version', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER "candidate_feedback_form_versions_no_update" BEFORE UPDATE ON "candidate_feedback_form_versions"
  FOR EACH ROW EXECUTE FUNCTION "candidate_feedback_no_update"();
CREATE TRIGGER "candidate_feedback_questions_no_update" BEFORE UPDATE ON "candidate_feedback_questions"
  FOR EACH ROW EXECUTE FUNCTION "candidate_feedback_no_update"();
CREATE TRIGGER "candidate_feedback_choices_no_update" BEFORE UPDATE ON "candidate_feedback_choices"
  FOR EACH ROW EXECUTE FUNCTION "candidate_feedback_no_update"();
