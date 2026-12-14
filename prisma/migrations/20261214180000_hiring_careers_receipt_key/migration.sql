-- Job distribution B2c (JOB_DISTRIBUTION_PLAN.md D8, BR-HIR-071): the careers page confirmation email as a stage-email
-- rule key, and when it was sent on the application. Additive only. The new value is used only by the next migration
-- (an enum value cannot be used in the transaction that added it). The mail_trigger value only keeps the two enums in
-- step: the confirmation is not kept in the candidate mail log (there is no candidate yet), so no message has it.

-- AlterEnum
ALTER TYPE "mail_rule_key" ADD VALUE 'APPLICATION_RECEIVED';

-- AlterEnum
ALTER TYPE "mail_trigger" ADD VALUE 'APPLICATION_RECEIVED';

-- AlterTable
ALTER TABLE "inbound_applications" ADD COLUMN     "receipt_sent_at" TIMESTAMPTZ(3);
