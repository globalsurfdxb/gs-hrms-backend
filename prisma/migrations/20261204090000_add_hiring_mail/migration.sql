-- Hiring step 8b: candidate email (templates, stage rules, settings, outbox and log). Generated with
-- `prisma migrate diff`, minus the drop of the hand-written letter_templates index (20261203105603), plus the
-- hand-written CHECKs, the case-insensitive name index and the built-in rows at the end.

-- CreateEnum
CREATE TYPE "mail_template_category" AS ENUM ('APPLICATION', 'SCREENING', 'INTERVIEW', 'REJECTION', 'OFFER', 'DOCUMENTS', 'ONBOARDING', 'OTHER');

-- CreateEnum
CREATE TYPE "mail_rule_key" AS ENUM ('APPLIED', 'SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW', 'OFFER', 'OFFER_SENT', 'HIRED', 'REJECTED', 'INTERVIEW_SCHEDULED', 'INTERVIEW_RESCHEDULED');

-- CreateEnum
CREATE TYPE "mail_rule_mode" AS ENUM ('ASK', 'AUTO', 'OFF');

-- CreateEnum
CREATE TYPE "mail_trigger" AS ENUM ('APPLIED', 'SCREENING', 'TECHNICAL_INTERVIEW', 'HR_INTERVIEW', 'OFFER', 'OFFER_SENT', 'HIRED', 'REJECTED', 'INTERVIEW_SCHEDULED', 'INTERVIEW_RESCHEDULED', 'MANUAL');

-- CreateEnum
CREATE TYPE "mail_status" AS ENUM ('DRAFT', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "mail_templates" (
    "id" VARCHAR(60) NOT NULL,
    "built_in" BOOLEAN NOT NULL,
    "name" VARCHAR(80),
    "category" "mail_template_category",
    "subject" VARCHAR(200),
    "body" TEXT,
    "location_id" TEXT,
    "attachments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "mail_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_stage_rules" (
    "key" "mail_rule_key" NOT NULL,
    "template_id" VARCHAR(60),
    "mode" "mail_rule_mode" NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3),

    CONSTRAINT "mail_stage_rules_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "mail_settings" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "from_name" VARCHAR(100) NOT NULL,
    "from_address" VARCHAR(254) NOT NULL,
    "signature" VARCHAR(1000) NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mail_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_messages" (
    "id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "application_id" UUID,
    "template_id" VARCHAR(60),
    "template_name" VARCHAR(80),
    "trigger" "mail_trigger" NOT NULL,
    "status" "mail_status" NOT NULL,
    "from_name" VARCHAR(100) NOT NULL,
    "from_address" VARCHAR(254) NOT NULL,
    "to_name" VARCHAR(200) NOT NULL,
    "to_address" VARCHAR(254) NOT NULL,
    "cc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bcc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subject" VARCHAR(300) NOT NULL,
    "body" TEXT NOT NULL,
    "missing" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "links_cipher" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "provider_id" VARCHAR(300),
    "error_code" VARCHAR(60),
    "created_by_id" UUID,
    "created_by_label" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" UUID,
    "sent_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mail_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_messages_candidate_id_created_at_idx" ON "mail_messages"("candidate_id", "created_at");

-- CreateIndex
CREATE INDEX "mail_messages_status_created_at_idx" ON "mail_messages"("status", "created_at");

-- CreateIndex
CREATE INDEX "mail_messages_created_at_idx" ON "mail_messages"("created_at");

-- AddForeignKey
ALTER TABLE "mail_templates" ADD CONSTRAINT "mail_templates_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_templates" ADD CONSTRAINT "mail_templates_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_stage_rules" ADD CONSTRAINT "mail_stage_rules_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "mail_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_stage_rules" ADD CONSTRAINT "mail_stage_rules_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_settings" ADD CONSTRAINT "mail_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "mail_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written ------------------------------------------------------------------------------------------------------

-- A built-in that follows its default text has none of its own; any other template has all four.
ALTER TABLE "mail_templates" ADD CONSTRAINT "mail_templates_text_check" CHECK (
  ("name" IS NULL AND "category" IS NULL AND "subject" IS NULL AND "body" IS NULL AND "built_in")
  OR ("name" IS NOT NULL AND "category" IS NOT NULL AND "subject" IS NOT NULL AND "body" IS NOT NULL)
);
ALTER TABLE "mail_templates" ADD CONSTRAINT "mail_templates_id_check" CHECK ("id" LIKE 'tpl-%');
-- Names are unique ignoring case (BR-HIR-036); untouched built-ins are checked against their code names by the service.
CREATE UNIQUE INDEX "mail_templates_name_lower_key" ON "mail_templates" (lower("name")) WHERE "name" IS NOT NULL;

ALTER TABLE "mail_stage_rules" ADD CONSTRAINT "mail_stage_rules_template_check"
  CHECK ("mode" = 'OFF' OR "template_id" IS NOT NULL);

ALTER TABLE "mail_settings" ADD CONSTRAINT "mail_settings_single_row" CHECK ("id" = 1);

ALTER TABLE "mail_messages" ADD CONSTRAINT "mail_messages_recipients_check"
  CHECK (cardinality("cc") <= 5 AND cardinality("bcc") <= 5);

-- The 15 built-in templates (text in src/modules/hiring/domain/mail-templates.ts) and the frontend's default rules.
INSERT INTO "mail_templates" ("id", "built_in") VALUES
  ('tpl-received', true), ('tpl-shortlisted', true), ('tpl-interview', true), ('tpl-resched', true),
  ('tpl-reminder', true), ('tpl-assignment', true), ('tpl-reject', true), ('tpl-discuss', true),
  ('tpl-docs-request', true), ('tpl-docs-fix', true), ('tpl-docs-verified', true), ('tpl-offer', true),
  ('tpl-offer-rem', true), ('tpl-joining', true), ('tpl-welcome', true);

INSERT INTO "mail_stage_rules" ("key", "template_id", "mode") VALUES
  ('APPLIED', 'tpl-received', 'AUTO'),
  ('SCREENING', 'tpl-shortlisted', 'ASK'),
  ('TECHNICAL_INTERVIEW', 'tpl-interview', 'ASK'),
  ('HR_INTERVIEW', 'tpl-interview', 'ASK'),
  ('OFFER', 'tpl-discuss', 'ASK'),
  ('OFFER_SENT', 'tpl-offer', 'ASK'),
  ('HIRED', 'tpl-welcome', 'AUTO'),
  ('REJECTED', 'tpl-reject', 'ASK'),
  ('INTERVIEW_SCHEDULED', 'tpl-interview', 'ASK'),
  ('INTERVIEW_RESCHEDULED', 'tpl-resched', 'ASK');
