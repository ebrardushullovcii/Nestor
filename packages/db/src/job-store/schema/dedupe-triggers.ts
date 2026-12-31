/**
 * A confirmed record a later revision of the same send call superseded (the
 * person or a check reopened it as uncertain, or recorded it not sent) is
 * history, not a duplicate: a later confirmation must never delete it.
 */
export function revisedSubmittedRecord(
  alias: string,
  exceptId?: string,
): string {
  return `EXISTS (
    SELECT 1 FROM send_outcomes later
    WHERE later.job_id = ${alias}.job_id
      AND later.rowid > ${alias}.rowid
      ${exceptId ? `AND later.id <> ${exceptId}` : ""}
      AND json_valid(later.value)
      AND json_extract(later.value, '$.outcome') <> 'submitted'
      AND json_extract(later.value, '$.idempotencyKey') = json_extract(${alias}.value, '$.idempotencyKey')
  )`;
}

function sendOutcomesDedupeTrigger(name: string, event: string): string {
  return `DROP TRIGGER IF EXISTS ${name};
CREATE TRIGGER ${name}
AFTER ${event} ON send_outcomes
WHEN json_valid(NEW.value)
  AND json_extract(NEW.value, '$.outcome') = 'submitted'
  AND (
    NULLIF(json_extract(NEW.value, '$.preflightId'), '') IS NOT NULL
    OR NULLIF(json_extract(NEW.value, '$.idempotencyKey'), '') IS NOT NULL
  )
BEGIN
  DELETE FROM send_outcomes
  WHERE id <> NEW.id
    AND job_id = NEW.job_id
    AND json_valid(value)
    AND json_extract(value, '$.outcome') = 'submitted'
    AND (
      (
        NULLIF(json_extract(NEW.value, '$.preflightId'), '') IS NOT NULL
        AND json_extract(value, '$.preflightId') = json_extract(NEW.value, '$.preflightId')
      )
      OR (
        NULLIF(json_extract(NEW.value, '$.idempotencyKey'), '') IS NOT NULL
        AND json_extract(value, '$.idempotencyKey') = json_extract(NEW.value, '$.idempotencyKey')
      )
    )
    AND NOT ${revisedSubmittedRecord("send_outcomes", "NEW.id")};
END;
`;
}

// Recreated on every open so existing databases stop deleting revised history.
const SEND_OUTCOMES_DEDUPE_TRIGGERS =
  sendOutcomesDedupeTrigger("send_outcomes_dedupe_submitted_insert", "INSERT") +
  sendOutcomesDedupeTrigger(
    "send_outcomes_dedupe_submitted_update",
    "UPDATE OF value",
  );

export const JOB_STORE_DEDUPE_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS application_needs_you_dedupe_insert AFTER INSERT ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;
CREATE TRIGGER IF NOT EXISTS application_needs_you_dedupe_update AFTER UPDATE OF task_id ON application_needs_you BEGIN
  DELETE FROM application_needs_you
  WHERE application_id = NEW.application_id
    AND task_id = NEW.task_id
    AND field_key <> NEW.field_key;
END;
${SEND_OUTCOMES_DEDUPE_TRIGGERS}`;
