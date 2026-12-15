import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckOutcome,
  type ReplyCheckPossibleMatch,
  type ReplyCheckState,
  type TrackerReplyChange,
  type TrackerReplySource,
} from "@nestor/contracts";
import { ChevronDown, MailCheck, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";

import { AutomaticReplyChecks, useAutomaticReplyChecks } from "./automatic-reply-checks";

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

export type ChangeScope = "all" | TrackerReplySource;
const changeScopes = [
  { value: "all", label: "All" },
  { value: "mailbox", label: "Email" },
  { value: "board", label: "Job boards" },
] as const;

function currentStatus(change: TrackerReplyChange) {
  if (!change.currentStatus || change.currentStatus === change.statusAfter) return null;
  const source = change.currentStatusSource;
  const attribution = source === "mailbox" ? " (email)"
    : source === "board" ? " (job board)"
    : source === "manual" ? " (manual)" : "";
  return `Tracker now shows ${TRACKER_STATUS_LABEL[change.currentStatus]}${attribution}`;
}

function ReplyTrackingDialog({ open, onClose, review, scope, setScope, onView, possibleMatches, mailboxAvailability }: {
  open: boolean;
  onClose: () => void;
  review: TrackerReplySource | undefined;
  scope: ChangeScope;
  setScope: (scope: ChangeScope) => void;
  onView?: ((jobId: number) => void) | undefined;
  possibleMatches?: ReplyCheckState["possibleMatches"];
  mailboxAvailability?: ReplyCheckState["availability"] | undefined;
}) {
  const mail = useAutomaticReplyChecks(false, open);
  const boards = useAutomaticReplyChecks(true, open);
  const [showLoading, setShowLoading] = useState(false);
  const [items, setItems] = useState<TrackerReplyChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [matchError, setMatchError] = useState("");
  // Settled replies leave at once, before the status read catches up.
  const [settled, setSettled] = useState<readonly number[]>([]);
  const revision = useRef(0);
  const session = useRef(0);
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
    if (!open) {
      setItems(null);
      setError("");
      setNotice("");
      setMatchError("");
      setSettled([]);
      setBusy(false);
      setShowLoading(false);
      return;
    }
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker" || change.deliveryChanged) void refresh();
    });
    void refresh();
    return () => {
      session.current++;
      revision.current++;
      stop();
    };
  }, [open, refresh]);

  async function undo(change: TrackerReplyChange) {
    const started = session.current;
    setBusy(true);
    setNotice("");
    try {
      const { changed, skipped } = await window.nestor.tracker.run(
        "undo_tracker_change",
        { undoId: change.undoId, jobId: change.jobId },
      );
      if (started !== session.current) return;
      // Publish the successful Undo and remove its button in the same
      // render, even if the subscription's list read is still in flight.
      if (changed) {
        revision.current++;
        setItems((rows) =>
          rows?.filter(
            (row) => row.jobId !== change.jobId || row.undoId !== change.undoId,
          ) ?? null,
        );
      }
      setNotice(
        changed
          ? `Undid the update for ${change.company} · ${change.title}.${skipped ? " Kept later changes." : ""}`
          : skipped
            ? "Kept later changes. Nothing could be undone."
            : "That update was already undone.",
      );
      await refresh();
    } catch {
      if (started === session.current) setError("Couldn’t undo that update.");
    } finally {
      if (started === session.current) setBusy(false);
    }
  }

  async function settle(match: ReplyCheckPossibleMatch, jobId: number | null) {
    const started = session.current;
    const role = match.roles.find((entry) => entry.jobId === jobId);
    setBusy(true);
    setNotice("");
    setMatchError("");
    try {
      const result = await window.nestor.tracker.run("resolve_possible_match", {
        id: match.id,
        jobId,
      });
      if (started !== session.current) return;
      setSettled((ids) => [...ids, match.id]);
      setNotice(
        !result.resolved
          ? "That reply was already settled."
          : !role
            ? "Dismissed the reply. Later checks won’t list it again."
            : result.update
              ? `Recorded the reply on ${role.company} · ${role.title}. You can undo it under Application changes.`
              : `Settled the reply. ${role.company} · ${role.title} already showed it.`,
      );
      await refresh();
    } catch {
      if (started === session.current) {
        setMatchError(jobId === null ? "Couldn’t dismiss that reply." : "Couldn’t assign that reply.");
      }
    } finally {
      if (started === session.current) setBusy(false);
    }
  }
  const matches = possibleMatches?.filter((match) => !settled.includes(match.id));
  const matchList = (
    <PossibleMatches
      groups={matches}
      busy={busy}
      error={matchError}
      onSettle={(match, jobId) => void settle(match, jobId)}
    />
  );

  const shown = items?.filter(
    (row) => scope === "all" || (row.source ?? "mailbox") === scope,
  );
  const loading = !items && !error;
  // Read all three panels in parallel. A fast local read paints a single
  // complete dialog. A slow read still gets an accessible, closable dialog.
  const ready = !loading && Boolean(mail.schedule || mail.error) &&
    Boolean(boards.schedule || boards.error);
  useEffect(() => {
    if (!open || ready) return;
    const timer = window.setTimeout(() => setShowLoading(true), 120);
    return () => window.clearTimeout(timer);
  }, [open, ready]);
  const pausedTogether = Boolean(
    mail.schedule?.enabled && boards.schedule?.enabled &&
    mail.schedule.paused && boards.schedule.paused &&
    !mail.schedule.checking && !boards.schedule.checking &&
    !mail.error && !boards.error,
  );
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
          <button type="button" className="focus-ring underline" onClick={() => void refresh()}>
            Refresh
          </button>
        </p>
      ) : null}
      <p role="status" className="text-foreground-soft empty:hidden">
        {notice}
      </p>
      {loading ? <p role="status">Loading changes…</p> : null}
      {!error && shown?.length === 0 ? (
        <p className="text-foreground-muted">
          {scope === "board"
            ? "No job board changes to undo."
            : scope === "mailbox"
              ? "No email changes to undo."
              : "No changes to undo. Updates from email and job boards will appear here."}
        </p>
      ) : null}
      <ul className="divide-y divide-(--surface-panel-border) empty:hidden">
        {shown?.map((change) => (
          <li
            key={`${change.undoId}-${change.jobId}`}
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
                <p className="font-medium">{change.company} · {change.title}</p>
              )}
              <p>{describe(change)}</p>
              <p className="font-medium empty:hidden" id={`current-${change.undoId}-${change.jobId}`}>
                {currentStatus(change)}
              </p>
              <p className="text-xs text-foreground-muted">
                {change.source === "board" ? "Job board" : "Mailbox"} · {change.automatic ? "Automatic check" : "Manual check"} · {time.format(Date.parse(change.at))}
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
        ))}
      </ul>
    </section>
  );
  return (
    <Dialog className="h-[40rem]" open={open && (ready || showLoading)} onClose={onClose} title="Reply tracking">
    <div className="grid gap-5 text-sm">
      {review === "mailbox" ? matchList : null}
      {review ? history : null}
      <div className={review ? "grid gap-5 border-t border-(--surface-panel-border) pt-4" : "grid gap-5"}>
        <AutomaticReplyChecks state={mail} mailboxAvailability={mailboxAvailability} sharedPause={pausedTogether} />
        <AutomaticReplyChecks state={boards} sharedPause={pausedTogether} />
        {pausedTogether ? (
          <p role="status" className="text-foreground-soft">
            Both checks will continue when you resume work on Home.
          </p>
        ) : null}
      </div>
      {review ? null : (
        <>
          {matchList}
          <div className="border-t border-(--surface-panel-border) pt-4">{history}</div>
        </>
      )}
    </div>
    </Dialog>
  );
}

const OUTCOME_LABEL: Record<ReplyCheckOutcome, string> = {
  replied: "Reply",
  assessment: "Assessment",
  interview: "Interview invitation",
  interview_rescheduled: "Interview rescheduled",
  offer: "Offer",
  rejected: "Rejection",
};

function PossibleMatches({ groups, busy, error, onSettle }: {
  groups: ReplyCheckState["possibleMatches"];
  busy: boolean;
  error: string;
  onSettle: (match: ReplyCheckPossibleMatch, jobId: number | null) => void;
}) {
  if (!groups?.length && !error) return null;
  const count = groups?.length ?? 0;
  return (
    <section className="grid gap-2 border-t border-(--surface-panel-border) pt-4">
      <h3 className="font-medium">Replies that could match more than one role</h3>
      {count ? (
        <p className="text-foreground-soft">
          Nestor couldn’t tell which role {count === 1 ? "this reply was" : "these replies were"} about
          {" "}and left {count === 1 ? "it" : "them"} out of your updates. Assign each to its role, or dismiss it.
        </p>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <ol className="grid gap-3 empty:hidden">
        {groups?.map((match, index) => {
          const label = match.title ?? (match.outcome ? OUTCOME_LABEL[match.outcome] : null);
          const heading = count > 1 ? `Reply ${index + 1}` : "Reply";
          const name = `${heading.toLowerCase()}${label ? `, ${label}` : ""}`;
          return (
            <li key={match.id} className="grid gap-1.5 break-words">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">
                  {heading}{label ? ` · ${label}` : ""}
                </p>
                <Button
                  aria-label={`Dismiss ${name}`}
                  disabled={busy}
                  size="compact"
                  variant="ghost"
                  onClick={() => onSettle(match, null)}
                >
                  <X aria-hidden />
                  Dismiss
                </Button>
              </div>
              {match.outcome ? null : (
                <p className="text-xs text-foreground-muted">
                  Found before Nestor kept what replies said. Check your inbox, log it on the right application, then dismiss it here.
                </p>
              )}
              <ul className="grid gap-1">
                {match.roles.map(({ jobId, title, company }) => (
                  <li key={jobId} className="flex items-center justify-between gap-3">
                    <span className="min-w-0">{company} · {title}</span>
                    {match.outcome ? (
                      <Button
                        aria-label={`Assign ${name} to ${company}, ${title}`}
                        disabled={busy}
                        size="compact"
                        variant="outline"
                        onClick={() => onSettle(match, jobId)}
                      >
                        Assign
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-foreground-muted">Found {time.format(Date.parse(match.foundAt))}</p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function ReplyTracking(props: {
  adjacent: boolean;
  updates: number;
  review?: boolean;
  reviewSource?: TrackerReplySource | undefined;
  scope?: ChangeScope;
  onScopeChange?: (scope: ChangeScope) => void;
  onView?: ((jobId: number) => void) | undefined;
  possibleMatches?: ReplyCheckState["possibleMatches"];
  mailboxAvailability?: ReplyCheckState["availability"] | undefined;
  /**
   * Controlled open state, so the dialog can live on a trigger that stays
   * mounted while a check runs (a notice's trigger disappears then).
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** False when another, always-mounted ReplyTracking shows the dialog. */
  withDialog?: boolean;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setOwnOpen(next);
    props.onOpenChange?.(next);
  };
  const review = props.reviewSource ?? (props.review ? "mailbox" : undefined);
  const [ownScope, setOwnScope] = useState<ChangeScope>(review ?? "all");
  const name = props.review
    ? props.updates ? "Review changes" : "Review possible matches"
    : "Reply tracking and changes";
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
        {!props.review && (props.updates > 0 || props.possibleMatches?.length) ? (
          <span aria-hidden className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary-fill ring-2 ring-background" />
        ) : null}
      </Button>
      {props.withDialog === false ? null : (
        <ReplyTrackingDialog
          open={open}
          onClose={() => setOpen(false)}
          review={review}
          scope={props.scope ?? ownScope}
          setScope={props.onScopeChange ?? setOwnScope}
          possibleMatches={props.possibleMatches}
          mailboxAvailability={props.mailboxAvailability}
          onView={props.onView}
        />
      )}
    </>
  );
}
