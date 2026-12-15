import {
  TRACKER_STATUS_LABEL,
  type TrackerReplyChange,
} from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { formatDateTime } from "@renderer/features/job-finder/lib/format-date";

export function RecentUpdates({
  changes,
  navigate,
}: {
  changes: TrackerReplyChange[];
  navigate: (to: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function undo(change: TrackerReplyChange) {
    setBusy(true);
    try {
      const { changed, skipped } = await window.nestor.tracker.run(
        "undo_tracker_change",
        {
          jobId: change.jobId,
          undoId: change.undoId,
        },
      );
      setNotice(
        changed
          ? `Undid the update for ${change.company}.${skipped ? " Kept later changes." : ""}`
          : skipped
            ? "Kept later changes."
            : "Already undone.",
      );
    } catch {
      setNotice("Couldn’t undo this update. Try again.");
    } finally {
      setBusy(false);
    }
  }
  if (!changes.length && !notice) return null;
  return (
    <section
      aria-label="Recent updates"
      className="surface-panel-shell min-w-0 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
    >
      <h2 className="text-sm font-semibold text-(--text-headline)">
        Recent updates
      </h2>
      <ul className="divide-y divide-(--surface-panel-border)">
        {changes.map((change) => (
          <li
            className="flex min-w-0 items-center gap-2 py-2"
            key={`${change.undoId}-${change.jobId}`}
          >
            <button
              className="grid min-w-0 flex-1 rounded-(--radius-small) text-left text-xs hover:bg-secondary/40 focus-ring"
              type="button"
              onClick={() =>
                navigate(
                  `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${change.jobId}`,
                )
              }
            >
              <span className="truncate font-medium text-foreground">
                {change.company} · {change.title}
              </span>
              <span className="text-foreground-soft">
                {change.source === "board" ? "Job board" : "Email"} ·{" "}
                {TRACKER_STATUS_LABEL[change.statusBefore]} →{" "}
                {TRACKER_STATUS_LABEL[change.statusAfter]}
                {" · "}
                <time dateTime={change.at}>{formatDateTime(change.at)}</time>
              </span>
            </button>
            <Button
              size="compact"
              variant="ghost"
              disabled={busy}
              onClick={() => void undo(change)}
              aria-label={`Undo update for ${change.company}, ${change.title}`}
            >
              Undo
            </Button>
          </li>
        ))}
      </ul>
      {notice ? (
        <p className="text-xs text-foreground-soft" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
