import { TRACKER_STATUS_LABEL, type TrackerReplyChange } from "@nestor/contracts";
import { ChevronDown, MailCheck, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

import { AutomaticReplyChecks } from "./automatic-reply-checks";

const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function describe(change: TrackerReplyChange) {
  if (change.statusBefore !== change.statusAfter)
    return `${TRACKER_STATUS_LABEL[change.statusBefore]} → ${TRACKER_STATUS_LABEL[change.statusAfter]}`;
  if (change.outcome === "interview_rescheduled") return "Interview rescheduled";
  if (change.outcome === "interview") return "Interview invitation";
  if (change.outcome === "assessment") return "Assessment received";
  if (change.outcome === "rejected") return "Rejection received";
  if (change.outcome === "offer") return "Offer received";
  return "Reply received";
}

function ReplyChanges() {
  const [items, setItems] = useState<TrackerReplyChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    try {
      const rows = await window.nestor.tracker.run("list_reply_changes", {});
      if (current === revision.current) {
        setItems(rows);
        setError("");
      }
    } catch {
      if (current === revision.current) setError("Couldn’t load reply changes.");
    }
  }, []);
  useEffect(() => {
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker") void refresh();
    });
    void refresh();
    return () => {
      revision.current++;
      stop();
    };
  }, [refresh]);

  async function undo(change: TrackerReplyChange) {
    setBusy(true);
    setNotice("");
    try {
      const { changed, skipped } = await window.nestor.tracker.run(
        "undo_tracker_change",
        { undoId: change.undoId, jobId: change.jobId },
      );
      setNotice(
        changed
          ? `Undid the update for ${change.company}.${skipped ? " Kept your later edits." : ""}`
          : skipped
            ? "Kept your later edits. Nothing could be undone."
            : "That update was already undone.",
      );
      await refresh();
    } catch {
      setError("Couldn’t undo that update.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-2 border-t border-(--surface-panel-border) pt-4">
      <h3 className="font-medium">Changes from your mailbox</h3>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}{" "}
          <button type="button" className="focus-ring underline" onClick={() => void refresh()}>
            Refresh
          </button>
        </p>
      ) : null}
      <p role="status" className="text-foreground-soft empty:hidden">
        {notice}
      </p>
      {!items && !error ? <p>Loading changes…</p> : null}
      {items?.length === 0 ? (
        <p className="text-foreground-muted">
          No changes to undo. When a reply changes an application, you’ll see it here.
        </p>
      ) : null}
      <ul className="divide-y divide-(--surface-panel-border) empty:hidden">
        {items?.map((change) => (
          <li
            key={`${change.undoId}-${change.jobId}`}
            className="flex items-center justify-between gap-3 py-3 first:pt-1"
          >
            <div className="grid min-w-0 gap-0.5 break-words">
              <p className="font-medium">{change.company} · {change.title}</p>
              <p>{describe(change)}</p>
              <p className="text-xs text-foreground-muted">
                {change.automatic ? "Automatic check" : "Manual check"} · {time.format(Date.parse(change.at))}
              </p>
            </div>
            <Button
              aria-label={`Undo ${describe(change)} for ${change.company}, ${change.title}`}
              disabled={busy}
              size="compact"
              variant="outline"
              onClick={() => void undo(change)}
            >
              <Undo2 aria-hidden />
              Undo
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReplyTracking(props: { adjacent: boolean; updates: number; review?: boolean }) {
  const [open, setOpen] = useState(false);
  const name = props.review ? "Review changes" : "Reply tracking and changes";
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label={name}
        title={name}
        size={props.review ? "compact" : props.adjacent ? "icon-sm" : "toolbar"}
        variant="outline"
        onClick={() => setOpen(true)}
        className={props.adjacent ? "-ml-px rounded-l-none" : undefined}
      >
        {props.review ? name : props.adjacent ? <ChevronDown aria-hidden /> : <><MailCheck aria-hidden />Reply tracking</>}
        {!props.review && props.updates > 0 ? (
          <span aria-hidden className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary-fill ring-2 ring-background" />
        ) : null}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Reply tracking">
        <div className="grid gap-5 text-sm">
          <AutomaticReplyChecks />
          <ReplyChanges />
        </div>
      </Dialog>
    </>
  );
}
