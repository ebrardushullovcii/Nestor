import type { ApplicationRow } from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";
import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import type { createBrowserPostingReader } from "../../job-search/posting-reads/browser-posting-reader";

export function readPriorApplicationVerdict(state: {
  jobs: JobStore;
  row: ApplicationRow;
}): NonNullable<
  Parameters<typeof createBrowserPostingReader>[0]["readPriorApplication"]
> {
  const { jobs, row } = state;

  return (jobId) => {
    const prior = jobs
      .sql(
        `SELECT state, posting_closed, disposition, error FROM applications
                         WHERE job_id = ? AND id <> ? ORDER BY id DESC LIMIT 1`,
      )
      .get(jobId, row.id) as
      | {
          state: string;
          posting_closed: number;
          disposition: string | null;
          error: string | null;
        }
      | undefined;
    if (prior) {
      return {
        state: prior.state,
        postingClosed: prior.posting_closed === 1,
        disposition: prior.disposition,
        error: prior.error,
      };
    }
    // applyJobs / retryPreparation reuse the single applications row per
    // job_id on retry (resetting error/disposition/posting_closed). Read the
    // preserved prior_verdict_json first, then retained execution_json (using
    // the real ApplyExecutionResult schema) or latest tracker note.
    const retained = jobs
      .sql(`SELECT prior_verdict_json FROM applications WHERE id = ?`)
      .get(row.id) as { prior_verdict_json: string | null } | undefined;
    if (retained?.prior_verdict_json) {
      try {
        const parsed = JSON.parse(retained.prior_verdict_json) as {
          state?: string;
          postingClosed?: boolean | number;
          disposition?: string | null;
          error?: string | null;
        };
        const postingClosed = Boolean(parsed.postingClosed);
        const disposition = parsed.disposition ?? null;
        return {
          state: postingClosed
            ? "closed"
            : disposition === "skipped"
              ? "skipped"
              : (parsed.state ?? "stopped"),
          postingClosed,
          disposition,
          error: parsed.error ?? null,
        };
      } catch {
        // Malformed legacy JSON should not block live verification.
      }
    }
    if (row.attempt > 1) {
      const execution = readPreviousApplicationExecution(jobs, row);
      if (execution) return execution;
      const priorNote = jobs
        .sql(
          `SELECT title, body FROM tracker_events
                           WHERE job_id = ? ORDER BY at DESC, id DESC LIMIT 1`,
        )
        .get(jobId) as { title: string; body: string | null } | undefined;
      if (priorNote) {
        const sanitizedTitle = sanitizeDurableMailboxEvidence(priorNote.title);
        const sanitizedBody = priorNote.body
          ? sanitizeDurableMailboxEvidence(priorNote.body)
          : null;
        return {
          state: "stopped",
          postingClosed: false,
          disposition: null,
          error: sanitizedBody
            ? `${sanitizedTitle}: ${sanitizedBody}`
            : sanitizedTitle,
        };
      }
    }
    return undefined;
  };
}

function readPreviousApplicationExecution(jobs: JobStore, row: ApplicationRow) {
  const priorDetail = jobs
    .sql(
      `SELECT execution_json FROM application_details
                           WHERE application_id = ? AND attempt < ?
                           ORDER BY attempt DESC LIMIT 1`,
    )
    .get(row.id, row.attempt) as { execution_json: string | null } | undefined;
  if (priorDetail?.execution_json) {
    try {
      const parsed = JSON.parse(priorDetail.execution_json) as {
        state?: string;
        skipReason?: string | null;
        blocker?: {
          code?: string;
          summary?: string;
          detail?: string | null;
        } | null;
        summary?: string;
        detail?: string;
      };
      const blockerObj =
        parsed.blocker && typeof parsed.blocker === "object"
          ? parsed.blocker
          : null;
      const skipReason =
        typeof parsed.skipReason === "string" && parsed.skipReason.trim()
          ? parsed.skipReason.trim()
          : null;
      const postingClosed = blockerObj?.code === "application_closed";
      function readRecordedExecutionError() {
        return (
          skipReason ||
          blockerObj?.detail?.trim() ||
          blockerObj?.summary?.trim() ||
          parsed.detail?.trim() ||
          parsed.summary?.trim() ||
          null
        );
      }
      const priorError = readRecordedExecutionError();
      return {
        state: postingClosed
          ? "closed"
          : skipReason
            ? "skipped"
            : (parsed.state ?? "stopped"),
        postingClosed,
        disposition: skipReason
          ? "skipped"
          : blockerObj && !postingClosed
            ? "blocked"
            : null,
        error: priorError,
      };
    } catch {
      // Malformed legacy JSON should not block live verification.
    }
  }
}
