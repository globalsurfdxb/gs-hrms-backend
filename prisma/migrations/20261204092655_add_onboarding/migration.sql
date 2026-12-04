-- CreateEnum
CREATE TYPE "onboarding_status" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'SENT_BACK', 'APPROVED', 'DISCARDED');

-- Case codes ONB-0001…, from the database (never computed in the browser).
CREATE SEQUENCE "onboarding_code_seq" START 1;

-- CreateTable
CREATE TABLE "onboardings" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL DEFAULT ('ONB-'::text || lpad((nextval('onboarding_code_seq'::regclass))::text, 4, '0'::text)),
    "offer_id" UUID,
    "employee_id" UUID,
    "location_id" TEXT NOT NULL,
    "status" "onboarding_status" NOT NULL DEFAULT 'DRAFT',
    "step" INTEGER NOT NULL DEFAULT 1,
    "name" VARCHAR(150) NOT NULL,
    "joining_date" DATE,
    "draft" JSONB NOT NULL DEFAULT '{}',
    "requested_role_id" UUID,
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "onboardings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_events" (
    "id" UUID NOT NULL,
    "onboarding_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "actor_label" TEXT NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "note" TEXT,

    CONSTRAINT "onboarding_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "onboardings_code_key" ON "onboardings"("code");

-- CreateIndex
CREATE UNIQUE INDEX "onboardings_employee_id_key" ON "onboardings"("employee_id");

-- CreateIndex
CREATE INDEX "onboardings_status_idx" ON "onboardings"("status");

-- CreateIndex
CREATE INDEX "onboardings_location_id_idx" ON "onboardings"("location_id");

-- CreateIndex
CREATE INDEX "onboarding_events_onboarding_id_idx" ON "onboarding_events"("onboarding_id");

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_requested_role_id_fkey" FOREIGN KEY ("requested_role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_onboarding_id_fkey" FOREIGN KEY ("onboarding_id") REFERENCES "onboardings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (docs/modules/onboarding-offboarding.md, decided 2026-12-04 D1).

-- BR-ONB-001: at most one open onboarding per offer (a discarded case does not block starting again).
CREATE UNIQUE INDEX "onboardings_offer_open_key" ON "onboardings"("offer_id") WHERE "status" <> 'DISCARDED';

ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_step_check" CHECK ("step" BETWEEN 1 AND 10);
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_name_check" CHECK (length(btrim("name")) > 0);
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_draft_object_check" CHECK (jsonb_typeof("draft") = 'object');
-- An employee exists exactly from submit on.
ALTER TABLE "onboardings" ADD CONSTRAINT "onboardings_employee_check"
  CHECK (("status" IN ('DRAFT', 'DISCARDED')) = ("employee_id" IS NULL));

-- The history is append-only.
CREATE FUNCTION "onboarding_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER "onboarding_events_no_update_delete" BEFORE UPDATE OR DELETE ON "onboarding_events"
  FOR EACH ROW EXECUTE FUNCTION "onboarding_append_only"();
