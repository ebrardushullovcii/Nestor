import type { ShortlistedApplication } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { applyFailureLine } from "../applications/apply-failure";

/** The shortlist projection carries failures. Deliberate stops live in application history. */
async function readStopReason(
  jobId: number,
  failure: ShortlistedApplication | null,
) {
  const api = window.nestor.jobFinder;
  let id = failure?.id;
  let reason = failure?.reason;
  if (!id) {
    const [row] = await api.applicationsForJobs({ jobIds: [jobId] });
    if (!row || !["stopped", "skipped", "failed"].includes(row.state))
      return null;
    id = row.id;
    reason = row.error;
  }
  try {
    const record = await api.getApplicationDetails({ id });
    if (record) {
      if (!["stopped", "skipped", "failed"].includes(record.application.state))
        return null;
      return (
        record.summary?.trim() ||
        applyFailureLine(
          record.detail?.trim() || record.application.error || reason,
        )
      );
    }
  } catch {
    // The row still carries its recorded reason when the details cannot be read.
  }
  return applyFailureLine(reason);
}

export function ApplicationStopReason(props: {
  jobId: number;
  failure: ShortlistedApplication | null;
}) {
  const { jobId, failure } = props;
  const [reason, setReason] = useState<string | null>(
    failure ? applyFailureLine(failure.reason) : null,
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
  if (!reason) return null;
  return (
    <p
      className="break-words text-sm text-foreground"
      data-apply-failed
      role="status"
    >
      {reason}
    </p>
  );
}
