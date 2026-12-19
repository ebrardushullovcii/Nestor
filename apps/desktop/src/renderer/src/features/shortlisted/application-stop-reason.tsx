import type { ShortlistedApplication } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { applyFailureLine } from "../applications/apply-failure";
import { CompactNote } from "./compact-note";

type StopState = "stopped" | "skipped" | "failed";
type StopReason = { state: StopState; text: string | null };

const STOP_LABEL: Record<StopState, string> = {
  failed: "Couldn’t apply",
  stopped: "Apply stopped",
  skipped: "Apply skipped",
};

function stopState(state: string): StopState | null {
  return state === "stopped" || state === "skipped" || state === "failed"
    ? state
    : null;
}

/** The shortlist projection carries failures. Deliberate stops live in application history. */
async function readStopReason(
  jobId: number,
  failure: ShortlistedApplication | null,
): Promise<StopReason | null> {
  const api = window.nestor.jobFinder;
  let id = failure?.id;
  let reason = failure?.reason;
  let state: StopState = "failed";
  if (!id) {
    const [row] = await api.applicationsForJobs({ jobIds: [jobId] });
    const rowState = row ? stopState(row.state) : null;
    if (!row || !rowState) return null;
    id = row.id;
    reason = row.error;
    state = rowState;
  }
  try {
    const record = await api.getApplicationDetails({ id });
    if (record) {
      const recordState = stopState(record.application.state);
      if (!recordState) return null;
      return {
        state: recordState,
        text:
          record.summary?.trim() ||
          applyFailureLine(
            record.detail?.trim() || record.application.error || reason,
          ),
      };
    }
  } catch {
    // The row still carries its recorded reason when the details cannot be read.
  }
  return { state, text: applyFailureLine(reason) };
}

export function ApplicationStopReason(props: {
  jobId: number;
  failure: ShortlistedApplication | null;
}) {
  const { jobId, failure } = props;
  const [reason, setReason] = useState<StopReason | null>(
    failure ? { state: "failed", text: applyFailureLine(failure.reason) } : null,
  );
  useEffect(() => {
    let revision = 0;
    function refresh() {
      const requested = ++revision;
      void readStopReason(jobId, failure)
        .then((next) => {
          if (revision === requested) setReason(next);
        })
        .catch(() => undefined);
    }
    refresh();
    const unsubscribe = window.nestor.jobFinder?.onApplicationsChange(
      (change) => {
        if (change.ids === null || change.ids.includes(jobId)) refresh();
      },
    );
    return () => {
      ++revision;
      unsubscribe?.();
    };
  }, [jobId, failure]);
  if (!reason?.text) return null;
  // One line in the pane's note strip, the rest a press away: the paper
  // keeps the height a four-line paragraph took above it.
  return (
    <CompactNote
      dataAttributes={{ "data-apply-failed": "" }}
      label={STOP_LABEL[reason.state]}
      role="status"
      subject="why Apply stopped"
      text={reason.text}
    />
  );
}
