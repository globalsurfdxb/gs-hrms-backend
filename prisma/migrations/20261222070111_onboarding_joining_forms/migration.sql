-- Onboarding O2: the joiner's own form (BR-ONB-002/003/004, D9). One per case; a new link replaces the token hash and
-- keeps the answers. Identity and bank numbers inside `answers` are FieldCipher output (rule 10).

-- CreateEnum
CREATE TYPE "joining_form_status" AS ENUM ('SENT', 'OPENED', 'SUBMITTED', 'REVOKED');

-- CreateTable
CREATE TABLE "joining_forms" (
    "id" UUID NOT NULL,
    "onboarding_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "status" "joining_form_status" NOT NULL DEFAULT 'SENT',
    "due_date" DATE NOT NULL,
    "last_day" DATE NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "sent_by_id" UUID NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "opened_at" TIMESTAMPTZ(3),
    "saved_at" TIMESTAMPTZ(3),
    "submitted_at" TIMESTAMPTZ(3),
    "imported_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "joining_forms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "joining_forms_onboarding_id_key" ON "joining_forms"("onboarding_id");

-- CreateIndex
CREATE UNIQUE INDEX "joining_forms_token_hash_key" ON "joining_forms"("token_hash");

-- AddForeignKey
ALTER TABLE "joining_forms" ADD CONSTRAINT "joining_forms_onboarding_id_fkey" FOREIGN KEY ("onboarding_id") REFERENCES "onboardings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "joining_forms" ADD CONSTRAINT "joining_forms_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: the link's last day is never before the due date (D9), and each status carries its time.
ALTER TABLE "joining_forms"
  ADD CONSTRAINT "joining_forms_last_day_check" CHECK ("last_day" >= "due_date"),
  ADD CONSTRAINT "joining_forms_submitted_check" CHECK ("status" <> 'SUBMITTED' OR "submitted_at" IS NOT NULL),
  ADD CONSTRAINT "joining_forms_revoked_check" CHECK ("status" <> 'REVOKED' OR "revoked_at" IS NOT NULL);
