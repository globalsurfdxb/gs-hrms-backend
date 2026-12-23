-- Onboarding O2 uploads (BR-ONB-025): the joiner attaches documents on their joining form, without an account, so
-- such an ONBOARDING_DOCUMENT has no uploader — like a candidate's PREOFFER_DOCUMENT or a careers CV. Hand-written: a
-- CHECK constraint only (Prisma does not model it). Every other file still names the employee who uploaded it.
-- `prisma migrate diff` also proposes dropping letter_templates_slot_version_desc_idx — that index is hand-written
-- (20261203105603) and stays.
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_uploader_chk";
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploader_chk"
  CHECK ("uploaded_by_id" IS NOT NULL OR "purpose"::text IN ('PREOFFER_DOCUMENT', 'CAREERS_CV', 'ONBOARDING_DOCUMENT'));
