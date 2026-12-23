import type {
  ApplicationLaneStatus,
  ShortlistedApplication,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { applyFailureLine } from "../applications/apply-failure";
import { CompactNote } from "./compact-note";

export type StopState = "stopped" | "skipped" | "failed";
export type StopReason = { state: StopState; text: string | null };

export const STOP_LABEL: Record<StopState, string> = {
  failed: "Couldn’t apply",
  stopped: "Apply stopped",
  skipped: "Apply skipped",
};

/** How an application that ended without sending is headed here; null while it is still in play. */
function stopState({
  lane,
  reason,
}: Pick<ApplicationLaneStatus, "lane" | "reason">): StopState | null {
  if (lane !== "not_sent" || reason === "closed") return null;
  if (reason === "failed" || reason === "checked_not_sent") return "failed";
  return reason === "skipped" ? "skipped" : "stopped";
}

/** The shortlist projection carries failures. Deliberate stops live in application history. */
async function readStopReason(
  jobId: number,
  failure: ShortlistedApplication | null,
): Promise<StopReason | null> {
  const api = window.nestor.jobFinder;
  if (!api) return failure ? { state: "failed", text: applyFailureLine(failure.detail) } : null;
  let id = failure?.id;
  let reason = failure?.detail;
  let state: StopState = "failed";
  if (!id) {
    const [row] = await api.applicationsForJobs({ jobIds: [jobId] });
    const rowState = row ? stopState(row.status) : null;
    if (!row || !rowState) return null;
    id = row.id;
    reason = row.error;
    state = rowState;
  }
  try {
    const record = await api.getApplicationDetails({ id });
    if (record) {
      const recordState = stopState(record.application.status);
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

export function useApplicationStopReason(
  jobId: number | null,
  failure: ShortlistedApplication | null,
  enabled = true,
): StopReason | null {
  const fallback: StopReason | null =
    enabled && failure
      ? { state: "failed", text: applyFailureLine(failure.detail) }
      : null;
  const [loaded, setLoaded] = useState<{
    jobId: number | null;
    failureKey: string;
    reason: StopReason | null;
  }>(() => ({
    jobId,
    failureKey: `${failure?.id ?? ""}:${failure?.triedAt ?? ""}:${failure?.detail ?? ""}`,
    reason: fallback,
  }));
  const failureKey = `${failure?.id ?? ""}:${failure?.triedAt ?? ""}:${failure?.detail ?? ""}`;
  useEffect(() => {
    if (!enabled || jobId === null) return undefined;
    const targetJobId = jobId;
    let revision = 0;
    function refresh() {
      const requested = ++revision;
      void readStopReason(targetJobId, failure)
        .then((next) => {
          if (revision === requested) {
            setLoaded({ jobId: targetJobId, failureKey, reason: next });
          }
        })
        .catch(() => undefined);
    }
    refresh();
    const unsubscribe = window.nestor.jobFinder?.onApplicationsChange(
      (change) => {
        if (change.ids === null || change.ids.includes(targetJobId)) refresh();
      },
    );
    return () => {
      ++revision;
      unsubscribe?.();
    };
  }, [enabled, jobId, failure, failureKey]);
  if (!enabled || jobId === null) return null;
  if (loaded.jobId !== jobId || loaded.failureKey !== failureKey) {
    return fallback;
  }
  return loaded.reason;
}

export function ApplicationStopReason(props: {
  jobId: number;
  failure: ShortlistedApplication | null;
}) {
  const reason = useApplicationStopReason(props.jobId, props.failure, true);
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
      tone={reason.state === "failed" ? "critical" : "neutral"}
    />
  );
}
