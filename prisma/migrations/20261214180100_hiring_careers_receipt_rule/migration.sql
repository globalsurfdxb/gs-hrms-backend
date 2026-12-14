-- Job distribution B2c (D8): the rule for the careers page confirmation, with the built-in "Application received"
-- template, off until HR turns it on.
INSERT INTO "mail_stage_rules" ("key", "template_id", "mode") VALUES
  ('APPLICATION_RECEIVED', 'tpl-received', 'OFF')
ON CONFLICT ("key") DO NOTHING;
