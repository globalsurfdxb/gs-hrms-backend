-- Candidate interview feedback, PR B4 (BR-HIR-064, D6): the two built-in templates (their text lives in code until
-- edited, as every built-in) and one stage-email rule per new key. The request email waits for HR (ASK); the reminder
-- is off until HR turns it on.
INSERT INTO "mail_templates" ("id", "built_in") VALUES
  ('tpl-feedback', true),
  ('tpl-feedback-reminder', true)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "mail_stage_rules" ("key", "template_id", "mode") VALUES
  ('FEEDBACK_REQUESTED', 'tpl-feedback', 'ASK'),
  ('FEEDBACK_REMINDER', 'tpl-feedback-reminder', 'OFF')
ON CONFLICT ("key") DO NOTHING;
