-- CreateEnum
CREATE TYPE "letter_template_source" AS ENUM ('UPLOAD', 'EDITED', 'RESET');

-- AlterTable
ALTER TABLE "offers" ADD COLUMN     "letter_edited" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "letter_signatory_name" TEXT,
ADD COLUMN     "letter_signatory_title" TEXT,
ADD COLUMN     "letter_template_id" UUID;

-- CreateTable
CREATE TABLE "letter_templates" (
    "id" UUID NOT NULL,
    "slot" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "company_id" UUID,
    "version" INTEGER NOT NULL,
    "html" TEXT,
    "source" "letter_template_source" NOT NULL,
    "file_name" VARCHAR(200),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "letter_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "letter_settings" (
    "location_id" TEXT NOT NULL,
    "per_company" BOOLEAN NOT NULL,
    "signatory_name" VARCHAR(100) NOT NULL,
    "signatory_title" VARCHAR(100) NOT NULL,
    "legal_entity" VARCHAR(150) NOT NULL,
    "footer" VARCHAR(600) NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "letter_settings_pkey" PRIMARY KEY ("location_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "letter_templates_slot_version_key" ON "letter_templates"("slot", "version");

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_letter_template_id_fkey" FOREIGN KEY ("letter_template_id") REFERENCES "letter_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "letter_settings" ADD CONSTRAINT "letter_settings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "letter_settings" ADD CONSTRAINT "letter_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (step 6a, spec BR-HIR-029…033) -------------------------------------------------------------------

-- The slot key is the location, or "location:company" — so it always matches the two columns.
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_slot_check" CHECK (
  "slot" = CASE WHEN "company_id" IS NULL THEN "location_id" ELSE "location_id" || ':' || "company_id"::text END
);
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_version_check" CHECK ("version" >= 1);
-- A reset version has no HTML; every other version has some.
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_html_check" CHECK (
  ("source" = 'RESET' AND "html" IS NULL) OR ("source" <> 'RESET' AND "html" IS NOT NULL AND length("html") > 0)
);
ALTER TABLE "letter_templates" ADD CONSTRAINT "letter_templates_html_length_check" CHECK (length("html") <= 2000000);
CREATE INDEX "letter_templates_slot_version_desc_idx" ON "letter_templates" ("slot", "version" DESC);

-- Versions are history: never changed or removed (decided 2026-12-03, D). Reuses the hiring append-only function.
CREATE TRIGGER "letter_templates_no_update_delete" BEFORE UPDATE OR DELETE ON "letter_templates"
  FOR EACH ROW EXECUTE FUNCTION "hiring_append_only"();

ALTER TABLE "letter_settings" ADD CONSTRAINT "letter_settings_text_check" CHECK (
  length(trim("signatory_name")) > 0 AND length(trim("signatory_title")) > 0 AND length(trim("legal_entity")) > 0
);
-- A hand-edited letter or a stored template version is only meaningful with a prepared letter.
ALTER TABLE "offers" ADD CONSTRAINT "offers_letter_template_id_check" CHECK (
  "letter_template_id" IS NULL OR "letter_html" IS NOT NULL
);
