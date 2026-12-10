-- Hiring 5a-ii PR 3: the pre-offer documents emails (asked for, sent back, verified) as stage-email rule keys and
-- mail triggers. PostgreSQL 12+ allows several ADD VALUE in one migration; the new values are used only by the next
-- migration (a value cannot be used in the transaction that added it).

-- AlterEnum
ALTER TYPE "mail_rule_key" ADD VALUE 'DOCS_REQUESTED';
ALTER TYPE "mail_rule_key" ADD VALUE 'DOCS_NEEDS_CHANGES';
ALTER TYPE "mail_rule_key" ADD VALUE 'DOCS_VERIFIED';

-- AlterEnum
ALTER TYPE "mail_trigger" ADD VALUE 'DOCS_REQUESTED';
ALTER TYPE "mail_trigger" ADD VALUE 'DOCS_NEEDS_CHANGES';
ALTER TYPE "mail_trigger" ADD VALUE 'DOCS_VERIFIED';
