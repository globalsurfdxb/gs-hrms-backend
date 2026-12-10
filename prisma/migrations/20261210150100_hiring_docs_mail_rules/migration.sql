-- Hiring 5a-ii PR 3: one stage-email rule per new key (exactly one row per key). ASK, as the frontend's documents
-- panel: HR sees the email before it goes. Templates are the built-ins inserted in 20261204090000_add_hiring_mail.
INSERT INTO "mail_stage_rules" ("key", "template_id", "mode") VALUES
  ('DOCS_REQUESTED', 'tpl-docs-request', 'ASK'),
  ('DOCS_NEEDS_CHANGES', 'tpl-docs-fix', 'ASK'),
  ('DOCS_VERIFIED', 'tpl-docs-verified', 'ASK')
ON CONFLICT ("key") DO NOTHING;
