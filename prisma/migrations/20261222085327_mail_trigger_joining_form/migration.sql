-- Onboarding O2 B2: the joining form email is kept in the candidate mail log with its own trigger, so a new link, a
-- stopped link or a discarded case can skip the waiting ones. Additive only. Note: `prisma migrate diff` also proposes
-- dropping letter_templates_slot_version_desc_idx — that index is hand-written (20261203105603) and stays.

-- AlterEnum
ALTER TYPE "mail_trigger" ADD VALUE 'JOINING_FORM';
