-- core/files: files that belong to a module before an employee exists (onboarding documents), and the development /
-- test disk store. Additive. `prisma migrate diff` also proposes dropping letter_templates_slot_version_desc_idx (a
-- hand-written DESC index Prisma does not model) — it is kept, as in 20261203130000_add_offer_link.

-- CreateEnum
CREATE TYPE "file_purpose" AS ENUM ('EMPLOYEE_FILE', 'ONBOARDING_DOCUMENT');

-- AlterEnum
ALTER TYPE "file_storage_provider" ADD VALUE 'LOCAL';

-- AlterTable: existing rows are employee files. The default only fills them; the app always sets the purpose.
ALTER TABLE "stored_files" ADD COLUMN     "purpose" "file_purpose" NOT NULL DEFAULT 'EMPLOYEE_FILE',
ALTER COLUMN "owner_employee_id" DROP NOT NULL;

ALTER TABLE "stored_files" ALTER COLUMN "purpose" DROP DEFAULT;

-- An employee file always has its employee; only a module's files may have none yet.
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_employee_file_owner_check"
  CHECK ("purpose" <> 'EMPLOYEE_FILE' OR "owner_employee_id" IS NOT NULL);
