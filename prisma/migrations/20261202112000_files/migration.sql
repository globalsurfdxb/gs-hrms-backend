CREATE TYPE "file_storage_provider" AS ENUM ('DROPBOX', 'AZURE_BLOB');

CREATE TABLE "stored_files" (
    "id" UUID NOT NULL,
    "provider" "file_storage_provider" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "owner_employee_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "original_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "stored_files_storage_key_key" ON "stored_files"("storage_key");
CREATE INDEX "stored_files_owner_employee_id_created_at_idx" ON "stored_files"("owner_employee_id", "created_at");
CREATE INDEX "stored_files_uploaded_by_id_idx" ON "stored_files"("uploaded_by_id");

ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_owner_employee_id_fkey"
  FOREIGN KEY ("owner_employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploaded_by_id_fkey"
  FOREIGN KEY ("uploaded_by_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
