-- Q10 (decided 2026-12-11): candidate retention. A candidate's personal data is removed 12 months after their last
-- activity (or by HR on request); the row stays as "Removed candidate" so applications still count.

-- AlterTable
ALTER TABLE "candidates" ADD COLUMN     "removed_at" TIMESTAMPTZ(3);

-- Hand-written: notes and stage history stay append-only, with one exception — removing a candidate's data blanks the
-- free text (a note's text to '', a stage change's note to NULL). Every other update, and every delete, is refused.
CREATE FUNCTION "candidate_notes_redact_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."text" = ''
     AND (NEW."id", NEW."candidate_id", NEW."author_id", NEW."at")
         IS NOT DISTINCT FROM (OLD."id", OLD."candidate_id", OLD."author_id", OLD."at") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER "candidate_notes_no_update_delete" ON "candidate_notes";
CREATE TRIGGER "candidate_notes_no_update_delete" BEFORE UPDATE OR DELETE ON "candidate_notes"
  FOR EACH ROW EXECUTE FUNCTION "candidate_notes_redact_only"();

CREATE FUNCTION "stage_changes_redact_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."note" IS NULL
     AND (NEW."id", NEW."application_id", NEW."at", NEW."actor_id", NEW."actor_label", NEW."from", NEW."to")
         IS NOT DISTINCT FROM (OLD."id", OLD."application_id", OLD."at", OLD."actor_id", OLD."actor_label", OLD."from", OLD."to") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER "application_stage_changes_no_update_delete" ON "application_stage_changes";
CREATE TRIGGER "application_stage_changes_no_update_delete" BEFORE UPDATE OR DELETE ON "application_stage_changes"
  FOR EACH ROW EXECUTE FUNCTION "stage_changes_redact_only"();
