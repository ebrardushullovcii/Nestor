import {
  TRACKER_STATUS_LABEL,
  type TrackerReplyChange,
} from "@nestor/contracts";
import { Check, Undo2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  type ChangeEntry,
  changeKey,
  type ChangeScope,
} from "./reply-review-types";

function ReplyChangeRow({
  entry,
  busy,
  onView,
  registerChangeRow,
  undo,
}: {
  entry: ChangeEntry;
  busy: boolean;
  onView: ((jobId: number) => void) | undefined;
  registerChangeRow: (key: string, node: HTMLLIElement | null) => void;
  undo: (change: TrackerReplyChange) => Promise<void>;
}) {
  const { change } = entry;
  const key = changeKey(change);
  if (entry.kind === "settled") {
    return (
      <li
        key={key}
        className="flex items-center py-3 first:pt-1"
        data-settled-change={entry.outcome}
        style={
          entry.minHeight ? { minHeight: `${entry.minHeight}px` } : undefined
        }
      >
        <div className="flex w-full items-center gap-2.5 rounded-(--radius-field) border border-dashed border-(--surface-panel-border) bg-(--surface-panel) px-3 py-2 text-foreground-soft break-words">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground-muted"
          >
            {entry.outcome === "undone" ? (
              <Undo2 className="size-3.5" />
            ) : (
              <Check className="size-3.5" />
            )}
          </span>
          <div className="grid min-w-0 gap-0.5">
            <p className="font-medium text-foreground">
              {entry.outcome === "undone"
                ? `Undone · ${change.company} · ${change.title}`
                : entry.outcome === "kept_later"
                  ? `No changes reverted · ${change.company} · ${change.title}`
                  : `Already undone · ${change.company} · ${change.title}`}
            </p>
            <p className="text-xs text-foreground-muted">
              {entry.outcome === "undone"
                ? `${describe(change)} reverted${entry.skipped ? " · Newer tracker updates kept" : ""}`
                : entry.outcome === "kept_later"
                  ? "Newer tracker updates stayed in place."
                  : "This update was already reverted."}
            </p>
          </div>
        </div>
      </li>
    );
  }
  return (
    <li
      key={key}
      ref={(node) => registerChangeRow(key, node)}
      className="flex items-center justify-between gap-3 py-3 first:pt-1"
    >
      <div className="grid min-w-0 gap-0.5 break-words">
        {onView ? (
          <button
            type="button"
            aria-label={`Open application for ${change.company}, ${change.title}`}
            className="focus-ring w-fit max-w-full rounded-(--radius-small) text-left font-medium hover:text-(--link) hover:underline"
            onClick={() => onView(change.jobId)}
          >
            {change.company} · {change.title}
          </button>
        ) : (
          <p className="font-medium">
            {change.company} · {change.title}
          </p>
        )}
        <p>{describe(change)}</p>
        <p
          className="font-medium empty:hidden"
          id={`current-${change.undoId}-${change.jobId}`}
        >
          {currentStatus(change)}
        </p>
        <p className="text-xs text-foreground-muted">
          {change.source === "board" ? "Job board" : "Mailbox"} ·{" "}
          {change.assigned
            ? "Assigned by you"
            : change.automatic
              ? "Automatic check"
              : "Manual check"}{" "}
          · {time.format(Date.parse(change.at))}
        </p>
      </div>
      <Button
        aria-label={`Undo ${describe(change)} for ${change.company}, ${change.title}`}
        aria-describedby={`current-${change.undoId}-${change.jobId}`}
        disabled={busy}
        size="compact"
        variant="outline"
        onClick={() => void undo(change)}
      >
        <Undo2 aria-hidden />
        Undo
      </Button>
    </li>
  );
}

export const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function describe(change: TrackerReplyChange) {
  if (change.statusBefore !== change.statusAfter)
    return `${TRACKER_STATUS_LABEL[change.statusBefore]} → ${TRACKER_STATUS_LABEL[change.statusAfter]}`;
  if (change.outcome === "interview_rescheduled")
    return "Interview rescheduled";
  if (change.outcome === "interview") return "Interview invitation";
  if (change.outcome === "assessment_completed") return "Assessment completed";
  if (change.outcome === "assessment") return "Assessment received";
  if (change.outcome === "rejected") return "Rejection received";
  if (change.outcome === "offer") return "Offer received";
  return "Reply received";
}

const changeScopes = [
  { value: "all", label: "All" },
  { value: "mailbox", label: "Email" },
  { value: "board", label: "Job boards" },
] as const;

function currentStatus(change: TrackerReplyChange) {
  if (!change.currentStatus || change.currentStatus === change.statusAfter)
    return null;
  const source = change.currentStatusSource;
  const attribution =
    source === "mailbox"
      ? " (email)"
      : source === "board"
        ? " (job board)"
        : source === "manual"
          ? " (manual)"
          : "";
  return `Tracker now shows ${TRACKER_STATUS_LABEL[change.currentStatus]}${attribution}`;
}

export function replyChangeHistory({
  loading,
  scope,
  setScope,
  setNotice,
  error,
  refresh,
  shownEntries,
  registerChangeRow,
  onView,
  busy,
  undo,
  items,
  activeShownCount,
  notice,
}: {
  loading: boolean;
  scope: ChangeScope;
  setScope: (scope: ChangeScope) => void;
  setNotice: (notice: string) => void;
  error: string;
  refresh: () => Promise<void>;
  shownEntries: ChangeEntry[] | null;
  registerChangeRow: (key: string, node: HTMLLIElement | null) => void;
  onView: ((jobId: number) => void) | undefined;
  busy: boolean;
  undo: (change: TrackerReplyChange) => Promise<void>;
  items: TrackerReplyChange[] | null;
  activeShownCount: number;
  notice: string;
}) {
  const history = (
    <section className="grid gap-2" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Application changes</h3>
        <SegmentedControl<ChangeScope>
          label="Change source"
          value={scope}
          onValueChange={(value) => {
            setScope(value);
            setNotice("");
          }}
          options={changeScopes}
        />
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}{" "}
          <button
            type="button"
            className="focus-ring underline"
            onClick={() => void refresh()}
          >
            Refresh
          </button>
        </p>
      ) : null}
      {loading ? <p role="status">Loading changes…</p> : null}
      <ul className="divide-y divide-(--surface-panel-border) empty:hidden">
        {shownEntries?.map((entry) => (
          <ReplyChangeRow
            busy={busy}
            entry={entry}
            key={changeKey(entry.change)}
            onView={onView}
            registerChangeRow={registerChangeRow}
            undo={undo}
          />
        ))}
      </ul>
      {!error && items !== null && activeShownCount === 0 ? (
        <p className="text-foreground-muted">
          {scope === "board"
            ? "No job board changes to undo."
            : scope === "mailbox"
              ? "No email changes to undo."
              : "No changes to undo. Updates from email and job boards will appear here."}
        </p>
      ) : null}
      <p role="status" className="text-foreground-soft empty:hidden">
        {notice}
      </p>
    </section>
  );

  return { history };
}
