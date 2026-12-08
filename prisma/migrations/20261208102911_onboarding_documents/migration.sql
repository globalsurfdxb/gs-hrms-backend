-- Onboarding documents (O3): one file per document slot of a case. The bytes and metadata are a stored_files row
-- (purpose ONBOARDING_DOCUMENT); the slots come from the work location's list (src/modules/onboarding/domain/documents.ts).

-- CreateTable
CREATE TABLE "onboarding_documents" (
    "onboarding_id" UUID NOT NULL,
    "slot" VARCHAR(40) NOT NULL,
    "file_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "onboarding_documents_pkey" PRIMARY KEY ("onboarding_id","slot"),
    CONSTRAINT "onboarding_documents_slot_check" CHECK ("slot" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_documents_file_id_key" ON "onboarding_documents"("file_id");

-- AddForeignKey
ALTER TABLE "onboarding_documents" ADD CONSTRAINT "onboarding_documents_onboarding_id_fkey" FOREIGN KEY ("onboarding_id") REFERENCES "onboardings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_documents" ADD CONSTRAINT "onboarding_documents_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;
