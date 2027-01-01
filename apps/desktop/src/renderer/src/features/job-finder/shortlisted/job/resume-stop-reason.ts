import { applyFailureLine } from "../../shared/notices/apply-failure";
import type { StopReason, StopState } from "./application-stop-reason";

function toStopState(state: string): StopState | null {
  return state === "stopped" || state === "skipped" || state === "failed"
    ? state
    : null;
}

export function sameStopReason(
  a: StopReason | null,
  b: StopReason | null,
): boolean {
  return (
    a === b ||
    (a !== null && b !== null && a.state === b.state && a.text === b.text)
  );
}

/** Reads any stopped/skipped/failed application reason alongside the resume so
 * notices commit in the exact same frame as the title and preview paper. */
export async function loadStopReason(
  jobId: number,
): Promise<StopReason | null> {
  const api = (window.nestor as Partial<typeof window.nestor> | undefined)
    ?.jobFinder;
  if (!api?.applicationsForJobs) return null;
  try {
    const [row] = await api.applicationsForJobs({ jobIds: [jobId] });
    const rowState = row ? toStopState(row.state) : null;
    if (!row || !rowState) return null;
    try {
      const record = await api.getApplicationDetails({ id: row.id });
      if (record) {
        const recordState = toStopState(record.application.state);
        if (!recordState) return null;
        return {
          state: recordState,
          text:
            record.summary?.trim() ||
            applyFailureLine(
              record.detail?.trim() || record.application.error || row.error,
            ),
        };
      }
    } catch {
      // Fall back to the row's recorded error when application details fail.
    }
    return { state: rowState, text: applyFailureLine(row.error) };
  } catch {
    return null;
  }
}
