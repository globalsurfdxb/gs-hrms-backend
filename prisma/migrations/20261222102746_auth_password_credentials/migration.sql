-- Email + password sign-in until Microsoft sign-in (B1): each person's own password, set by an admin through the API;
-- only a salted scrypt hash is stored. The table is dropped once Microsoft sign-in replaces it. Additive only. Note:
-- `prisma migrate diff` also proposes dropping letter_templates_slot_version_desc_idx — that index is hand-written
-- (20261203105603) and stays.

-- AlterEnum
ALTER TYPE "auth_method" ADD VALUE 'PASSWORD';

-- CreateTable
CREATE TABLE "password_credentials" (
    "id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "password_hash" TEXT NOT NULL,
    "set_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "last_sign_in_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "password_credentials_employee_id_key" ON "password_credentials"("employee_id");

-- AddForeignKey
ALTER TABLE "password_credentials" ADD CONSTRAINT "password_credentials_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
