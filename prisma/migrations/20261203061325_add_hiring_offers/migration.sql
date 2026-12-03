-- Hand-written: OFF-0001 codes come from a sequence so concurrent saves never share a code.
CREATE SEQUENCE "hiring_offer_code_seq" START 1;
-- CreateEnum
CREATE TYPE "doc_request_status" AS ENUM ('REQUESTED', 'OPENED', 'SUBMITTED', 'NEEDS_CHANGES', 'VERIFIED', 'DECLINED', 'WAIVED');

-- CreateEnum
CREATE TYPE "doc_item_status" AS ENUM ('PENDING', 'RECEIVED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "offer_status" AS ENUM ('DRAFT', 'SENT', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "offer_response_via" AS ENUM ('LINK', 'HR');

-- CreateTable
CREATE TABLE "doc_requests" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "status" "doc_request_status" NOT NULL DEFAULT 'REQUESTED',
    "due_date" DATE NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "sent_by_id" UUID NOT NULL,
    "waived_reason" TEXT,
    "waived_by_id" UUID,
    "waived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "doc_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doc_items" (
    "request_id" UUID NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "hint" TEXT NOT NULL DEFAULT '',
    "required" BOOLEAN NOT NULL,
    "status" "doc_item_status" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,

    CONSTRAINT "doc_items_pkey" PRIMARY KEY ("request_id","key")
);

-- CreateTable
CREATE TABLE "offers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL DEFAULT ('OFF-'::text || lpad((nextval('hiring_offer_code_seq'::regclass))::text, 4, '0'::text)),
    "application_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "location_id" TEXT NOT NULL,
    "status" "offer_status" NOT NULL DEFAULT 'DRAFT',
    "currency" CHAR(3) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "over_budget" BOOLEAN NOT NULL,
    "joining_date" DATE NOT NULL,
    "probation_months" INTEGER NOT NULL,
    "expiry_date" DATE NOT NULL,
    "letter_html" TEXT,
    "letter_at" TIMESTAMPTZ(3),
    "letter_template" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "sent_by_id" UUID,
    "responded_at" TIMESTAMPTZ(3),
    "responded_via" "offer_response_via",
    "response_note" TEXT,
    "decline_reason" TEXT,
    "employee_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer_lines" (
    "offer_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" VARCHAR(60) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "offer_lines_pkey" PRIMARY KEY ("offer_id","position")
);

-- CreateTable
CREATE TABLE "offer_events" (
    "id" UUID NOT NULL,
    "offer_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "actor_label" TEXT NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "offer_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "doc_requests_application_id_key" ON "doc_requests"("application_id");

-- CreateIndex
CREATE INDEX "doc_requests_status_idx" ON "doc_requests"("status");

-- CreateIndex
CREATE UNIQUE INDEX "offers_code_key" ON "offers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "offers_application_id_key" ON "offers"("application_id");

-- CreateIndex
CREATE INDEX "offers_status_idx" ON "offers"("status");

-- CreateIndex
CREATE INDEX "offers_location_id_idx" ON "offers"("location_id");

-- CreateIndex
CREATE INDEX "offer_events_offer_id_at_idx" ON "offer_events"("offer_id", "at");

-- AddForeignKey
ALTER TABLE "doc_requests" ADD CONSTRAINT "doc_requests_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doc_requests" ADD CONSTRAINT "doc_requests_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doc_requests" ADD CONSTRAINT "doc_requests_waived_by_id_fkey" FOREIGN KEY ("waived_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doc_items" ADD CONSTRAINT "doc_items_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "doc_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_lines" ADD CONSTRAINT "offer_lines_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written.
ALTER SEQUENCE "hiring_offer_code_seq" OWNED BY "offers"."code";

-- Rules the database also guards (the service checks them first).
-- BR-HIR-025: a waiver carries its reason, who and when.
ALTER TABLE "doc_requests"
  ADD CONSTRAINT "doc_requests_waived_chk" CHECK (
    ("status" = 'WAIVED') = ("waived_reason" IS NOT NULL AND "waived_by_id" IS NOT NULL AND "waived_at" IS NOT NULL)
  );

-- BR-HIR-011: a positive total, expiry on or before joining, a probation the form offers.
-- BR-HIR-013/028: an answer only on an answered offer; a sent offer has its letter.
ALTER TABLE "offers"
  ADD CONSTRAINT "offers_total_chk" CHECK ("total" > 0),
  ADD CONSTRAINT "offers_expiry_chk" CHECK ("expiry_date" <= "joining_date"),
  ADD CONSTRAINT "offers_probation_chk" CHECK ("probation_months" IN (0, 1, 2, 3, 6)),
  ADD CONSTRAINT "offers_sent_has_letter_chk" CHECK ("status" = 'DRAFT' OR "letter_html" IS NOT NULL),
  ADD CONSTRAINT "offers_responded_chk" CHECK (
    ("status" IN ('ACCEPTED', 'DECLINED')) = ("responded_at" IS NOT NULL AND "responded_via" IS NOT NULL)
  ),
  ADD CONSTRAINT "offers_employee_chk" CHECK ("employee_id" IS NULL OR "status" = 'ACCEPTED');

ALTER TABLE "offer_lines"
  ADD CONSTRAINT "offer_lines_amount_chk" CHECK ("amount" >= 0),
  ADD CONSTRAINT "offer_lines_label_chk" CHECK (char_length(btrim("label")) >= 1);

-- The offer timeline is append-only, like job and stage history.
CREATE TRIGGER "offer_events_no_update_delete" BEFORE UPDATE OR DELETE ON "offer_events"
  FOR EACH ROW EXECUTE FUNCTION "hiring_append_only"();