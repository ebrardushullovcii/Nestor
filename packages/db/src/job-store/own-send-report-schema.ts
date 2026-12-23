/**
 * The person's own report that they sent an application themselves ("I sent
 * it myself") on a row Apply had left unsent, with what the report replaced,
 * so Undo can put the row back exactly as it was (`own-send-report.ts`).
 *
 * Such a report is the person's word on the row. It was never a send of
 * ours, so it has no key, marker or outcome in the send ledger, and none is
 * written, changed or freed here. A report stays after it is undone, with
 * its correction beside it.
 */
export const OWN_SEND_REPORT_SCHEMA = `
CREATE TABLE IF NOT EXISTS application_own_send_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  -- The report as the row holds it (applications.submission_outcome_id).
  outcome_id TEXT NOT NULL,
  reported_at INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  -- What the report replaced; emptied once Undo has put it back.
  before_json TEXT NOT NULL,
  undone_at INTEGER,
  correction_json TEXT
);
CREATE INDEX IF NOT EXISTS application_own_send_reports_open
  ON application_own_send_reports(application_id) WHERE undone_at IS NULL;
`;
