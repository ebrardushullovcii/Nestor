import {
  TRACKER_STATUS_LABEL,
  type TrackerReplyChange,
} from "@nestor/contracts";
import { X } from "lucide-react";
import { useRef, useState } from "react";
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
  const sectionRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  function dismissNotice() {
    if (changes.length > 0 && headingRef.current) {
      headingRef.current.focus();
    } else if (sectionRef.current) {
      const section = sectionRef.current;
      const container = section.closest("main") ?? section.parentElement;
      const target =
        section.nextElementSibling?.querySelector<HTMLElement>(
          "button:not([disabled]), a[href], h2, [tabindex]",
        ) ??
        section.previousElementSibling?.querySelector<HTMLElement>(
          "button:not([disabled]), a[href], h2, [tabindex]",
        ) ??
        container?.querySelector<HTMLElement>(
          "h1, button:not([disabled]), a[href]",
        ) ??
        container;
      if (target) {
        if (!target.hasAttribute("tabindex") && target.tabIndex < 0) {
          target.setAttribute("tabindex", "-1");
        }
        target.focus();
      }
    }
    setNotice("");
  }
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
      ref={sectionRef}
    >
      <h2
        className="text-sm font-semibold text-(--text-headline)"
        ref={headingRef}
        tabIndex={-1}
      >
        Recent updates
      </h2>
      <ul className="min-w-0 divide-y divide-(--surface-panel-border)">
        {changes.map((change) => (
          <li
            className="flex min-w-0 items-center gap-2 py-2"
            key={`${change.undoId}-${change.jobId}`}
          >
            <button
              className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] rounded-(--radius-small) px-1 py-0.5 text-left text-(length:--text-small) leading-5 hover:bg-secondary/40 focus-ring"
              type="button"
              onClick={() =>
                navigate(
                  `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${change.jobId}`,
                )
              }
            >
              <span
                className="line-clamp-2 wrap-anywhere text-(length:--text-item) font-medium text-foreground"
                title={`${change.company} · ${change.title}`}
              >
                {change.company} · {change.title}
              </span>
              <span className="min-w-0 break-words text-foreground-soft">
                {change.source === "board" ? "Job board" : "Email"} ·{" "}
                {change.statusBefore === change.statusAfter
                  ? `${TRACKER_STATUS_LABEL[change.statusAfter]} updated`
                  : `${TRACKER_STATUS_LABEL[change.statusBefore]} → ${TRACKER_STATUS_LABEL[change.statusAfter]}`}
                {" · "}
                <time className="whitespace-nowrap" dateTime={change.at}>
                  {formatDateTime(change.at)}
                </time>
              </span>
            </button>
            <Button
              size="default"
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
        <div
          className="mt-1 flex min-w-0 items-center justify-between gap-2 text-xs text-foreground-soft"
          role="status"
        >
          <p className="min-w-0 flex-1 break-words">{notice}</p>
          <Button
            aria-label="Dismiss update notice"
            onClick={dismissNotice}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <X aria-hidden />
          </Button>
        </div>
      ) : null}
    </section>
  );
}
