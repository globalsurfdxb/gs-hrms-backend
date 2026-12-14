-- Malware scan of stored files (job distribution B0, D6). Existing files were uploaded by known people and stay
-- NOT_SCANNED; files taken from the public are saved PENDING and served only once CLEAN.

-- CreateEnum
CREATE TYPE "file_scan_status" AS ENUM ('NOT_SCANNED', 'PENDING', 'CLEAN', 'INFECTED');

-- AlterTable
ALTER TABLE "stored_files" ADD COLUMN     "scan_status" "file_scan_status" NOT NULL DEFAULT 'NOT_SCANNED',
ADD COLUMN     "scanned_at" TIMESTAMPTZ(3);

-- The scan's answer and its time go together.
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_scanned_at_check"
  CHECK (("scanned_at" IS NOT NULL) = ("scan_status" IN ('CLEAN', 'INFECTED')));

-- Hand-written partial index (not expressible in the Prisma schema): the sweep that queues pending files again.
CREATE INDEX "stored_files_scan_pending_idx" ON "stored_files" ("created_at") WHERE "scan_status" = 'PENDING';
