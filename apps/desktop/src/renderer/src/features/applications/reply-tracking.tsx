import { HintTip } from "@renderer/components/ui/tooltip";
import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckOutcome,
  type ReplyCheckPossibleMatch,
  type ReplyCheckState,
  type TrackerReplyChange,
  type TrackerReplySource,
  type TrackerStatus,
} from "@nestor/contracts";
import { Check, ChevronDown, MailCheck, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { cn } from "@renderer/lib/cn";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";

import { AutomaticReplyChecks, useAutomaticReplyChecks } from "./automatic-reply-checks";

const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const dayOnly = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});

type SettledMatch = {
  match: ReplyCheckPossibleMatch;
  action: "assigned" | "dismissed" | "already_settled";
  role?: { jobId: number; company: string; title: string };
  alreadyMatched?: boolean;
  undoId: number | null;
  minHeight?: number;
  seenRemoved?: boolean;
};

type PossibleMatchEntry =
  | { kind: "active"; match: ReplyCheckPossibleMatch }
  | ({ kind: "settled" } & SettledMatch);

type SettledChange = {
  change: TrackerReplyChange;
  outcome: "undone" | "kept_later" | "already_undone";
  skipped: number;
  minHeight?: number;
};

type ChangeEntry =
  | { kind: "active"; change: TrackerReplyChange }
  | ({ kind: "settled" } & SettledChange);

function changeKey(change: Pick<TrackerReplyChange, "undoId" | "jobId">): string {
  return `${change.undoId}-${change.jobId}`;
}

function measureRowHeight(node: HTMLLIElement | undefined): number {
  if (!node) return 0;
  const rectHeight = node.getBoundingClientRect().height;
  return rectHeight > 0 ? rectHeight : node.offsetHeight;
}

function describe(change: TrackerReplyChange) {
  if (change.statusBefore !== change.statusAfter)
    return `${TRACKER_STATUS_LABEL[change.statusBefore]} → ${TRACKER_STATUS_LABEL[change.statusAfter]}`;
  if (change.outcome === "interview_rescheduled") return "Interview rescheduled";
  if (change.outcome === "interview") return "Interview invitation";
  if (change.outcome === "assessment_completed") return "Assessment completed";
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
  // Settled replies stay as inert confirmation rows in place for this dialog
  // session so lower cards and Assign/Dismiss buttons never snap upward under
  // the cursor.
  const [settled, setSettled] = useState<Record<number, SettledMatch>>({});
  const [sessionOrder, setSessionOrder] = useState<number[]>([]);
  const cardRefs = useRef(new Map<number, HTMLLIElement>());
  // Undone changes stay as inert confirmation rows in place for this dialog
  // session so lower rows and Undo buttons never slide under the cursor.
  const [settledChanges, setSettledChanges] = useState<Record<string, SettledChange>>({});
  const [changeOrder, setChangeOrder] = useState<string[]>([]);
  const changeRefs = useRef(new Map<string, HTMLLIElement>());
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
      setSettled({});
      setSessionOrder([]);
      cardRefs.current.clear();
      setSettledChanges({});
      setChangeOrder([]);
      changeRefs.current.clear();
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

  useEffect(() => {
    if (!open) return;
    const liveIds = new Set((possibleMatches ?? []).map((match) => match.id));
    setSettled((current) => {
      let changed = false;
      const next: Record<number, SettledMatch> = {};
      for (const [key, entry] of Object.entries(current)) {
        const id = Number(key);
        if (!liveIds.has(id)) {
          if (!entry.seenRemoved) {
            next[id] = { ...entry, seenRemoved: true };
            changed = true;
          } else {
            next[id] = entry;
          }
          continue;
        }
        // If an Undo outside this dialog restored the match after it left
        // possibleMatches, clear its settled placeholder so it becomes active.
        if (entry.seenRemoved) {
          changed = true;
          continue;
        }
        next[id] = entry;
      }
      return changed ? next : current;
    });
  }, [open, possibleMatches]);

  useEffect(() => {
    if (!open) return;
    const liveIds = (possibleMatches ?? []).map((match) => match.id);
    setSessionOrder((prev) => {
      const seen = new Set(prev);
      const added = liveIds.filter((id) => !seen.has(id));
      return added.length ? [...prev, ...added] : prev;
    });
  }, [open, possibleMatches]);

  useEffect(() => {
    if (!open || !items) return;
    const liveKeys = items.map(changeKey);
    setChangeOrder((prev) => {
      if (!prev.length) return liveKeys;
      const seen = new Set(prev);
      const added = liveKeys.filter((key) => !seen.has(key));
      return added.length ? [...added, ...prev] : prev;
    });
  }, [open, items]);

  async function undo(change: TrackerReplyChange) {
    const started = session.current;
    const key = changeKey(change);
    const minHeight = measureRowHeight(changeRefs.current.get(key));
    setBusy(true);
    setNotice("");
    try {
      const { changed, skipped } = await window.nestor.tracker.run(
        "undo_tracker_change",
        { undoId: change.undoId, jobId: change.jobId },
      );
      if (started !== session.current) return;
      // Publish the successful Undo and replace its row with an inert settled
      // confirmation in place in the same render, even if the subscription's
      // list read is still in flight.
      const outcome: SettledChange["outcome"] = changed
        ? "undone"
        : skipped
          ? "kept_later"
          : "already_undone";
      setSettledChanges((current) => ({
        ...current,
        [key]: {
          change,
          outcome,
          skipped,
          ...(minHeight > 0 ? { minHeight } : {}),
        },
      }));
      if (changed) {
        revision.current++;
        setItems((rows) =>
          rows?.filter(
            (row) => row.jobId !== change.jobId || row.undoId !== change.undoId,
          ) ?? null,
        );
        setSettled((current) => {
          let removed = false;
          const next: Record<number, SettledMatch> = {};
          for (const [entryKey, entry] of Object.entries(current)) {
            if (entry.undoId === change.undoId) {
              removed = true;
              continue;
            }
            next[Number(entryKey)] = entry;
          }
          return removed ? next : current;
        });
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
    const minHeight = measureRowHeight(cardRefs.current.get(match.id));
    setBusy(true);
    setNotice("");
    setMatchError("");
    try {
      const result = await window.nestor.tracker.run("resolve_possible_match", {
        id: match.id,
        jobId,
      });
      if (started !== session.current) return;
      setSettled((current) => ({
        ...current,
        [match.id]: {
          match,
          action: !result.resolved
            ? "already_settled"
            : role
              ? "assigned"
              : "dismissed",
          ...(role ? { role } : {}),
          ...(role && result.resolved && !result.update ? { alreadyMatched: true } : {}),
          undoId: result.undoId,
          ...(minHeight > 0 ? { minHeight } : {}),
        },
      }));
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
  const liveById = new Map((possibleMatches ?? []).map((match) => [match.id, match]));
  const orderedIds: number[] = [];
  const seenIds = new Set<number>();
  for (const id of sessionOrder) {
    if (id in settled || liveById.has(id)) {
      orderedIds.push(id);
      seenIds.add(id);
    }
  }
  for (const match of possibleMatches ?? []) {
    if (!seenIds.has(match.id)) {
      orderedIds.push(match.id);
      seenIds.add(match.id);
    }
  }
  const matchEntries: PossibleMatchEntry[] = orderedIds.map((id) => {
    const settledEntry = settled[id];
    if (settledEntry) return { kind: "settled", ...settledEntry };
    return { kind: "active", match: liveById.get(id)! };
  });
  const registerCard = useCallback((id: number, node: HTMLLIElement | null) => {
    if (node) cardRefs.current.set(id, node);
    else cardRefs.current.delete(id);
  }, []);
  const registerChangeRow = useCallback((key: string, node: HTMLLIElement | null) => {
    if (node) changeRefs.current.set(key, node);
    else changeRefs.current.delete(key);
  }, []);
  const matchList = (
    <PossibleMatches
      entries={matchEntries}
      busy={busy}
      error={matchError}
      onRegisterCard={registerCard}
      onSettle={(match, jobId) => void settle(match, jobId)}
    />
  );

  const liveChangesByKey = new Map((items ?? []).map((row) => [changeKey(row), row]));
  const orderedChangeKeys: string[] = [];
  const seenChangeKeys = new Set<string>();
  for (const key of changeOrder) {
    if (key in settledChanges || liveChangesByKey.has(key)) {
      orderedChangeKeys.push(key);
      seenChangeKeys.add(key);
    }
  }
  for (const row of items ?? []) {
    const key = changeKey(row);
    if (!seenChangeKeys.has(key)) {
      orderedChangeKeys.push(key);
      seenChangeKeys.add(key);
    }
  }
  const changeEntries: ChangeEntry[] = orderedChangeKeys.map((key) => {
    const settledEntry = settledChanges[key];
    if (settledEntry) return { kind: "settled", ...settledEntry };
    return { kind: "active", change: liveChangesByKey.get(key)! };
  });
  const shownEntries = items === null
    ? null
    : changeEntries.filter(
        (entry) => scope === "all" || (entry.change.source ?? "mailbox") === scope,
      );
  const activeShownCount = shownEntries?.filter((entry) => entry.kind === "active").length ?? 0;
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
      {loading ? <p role="status">Loading changes…</p> : null}
      <ul className="divide-y divide-(--surface-panel-border) empty:hidden">
        {shownEntries?.map((entry) => {
          const { change } = entry;
          const key = changeKey(change);
          if (entry.kind === "settled") {
            return (
              <li
                key={key}
                className="flex items-center py-3 first:pt-1"
                data-settled-change={entry.outcome}
                style={entry.minHeight ? { minHeight: `${entry.minHeight}px` } : undefined}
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
                  <p className="font-medium">{change.company} · {change.title}</p>
                )}
                <p>{describe(change)}</p>
                <p className="font-medium empty:hidden" id={`current-${change.undoId}-${change.jobId}`}>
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
        })}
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
  return (
    <Dialog className="h-[40rem]" open={open && (ready || showLoading)} onClose={onClose} title="Reply tracking">
    <div className="grid gap-5 pb-4 text-sm">
      {review === "mailbox" ? matchList : null}
      {review ? history : null}
      <div className={review ? "grid gap-5 border-t border-(--surface-panel-border) pt-4" : "grid gap-5"}>
        <AutomaticReplyChecks state={mail} mailboxAvailability={mailboxAvailability} sharedPause={pausedTogether} />
        <AutomaticReplyChecks state={boards} sharedPause={pausedTogether} />
        {pausedTogether ? (
          <p role="status" className="text-foreground-soft">
            Both checks continue when you resume work in Browser, the daily run
            or the assistant, wherever you paused it.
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
  assessment_completed: "Assessment completed",
  interview: "Interview invitation",
  interview_rescheduled: "Interview rescheduled",
  offer: "Offer",
  rejected: "Rejection",
};

const OUTCOME_TARGET_STATUS: Record<ReplyCheckOutcome, TrackerStatus> = {
  replied: "replied",
  assessment: "assessment",
  assessment_completed: "assessment",
  interview: "interview",
  interview_rescheduled: "interview",
  offer: "offer",
  rejected: "rejected",
};

const OUTCOME_BADGE_TONE: Record<ReplyCheckOutcome, BadgeTone> = {
  replied: "neutral",
  assessment: "active",
  assessment_completed: "active",
  interview: "active",
  interview_rescheduled: "active",
  offer: "positive",
  rejected: "critical",
};

function formatPossibleMatchMeta(match: ReplyCheckPossibleMatch): string {
  const parts: string[] = [];
  if (match.occurredAt) {
    const parsed = Date.parse(match.occurredAt);
    if (Number.isFinite(parsed)) {
      parts.push(
        `Received ${match.occurredAtPrecision === "day" ? dayOnly.format(parsed) : time.format(parsed)}`,
      );
    }
  }
  if (match.dueAt) {
    const parsed = Date.parse(match.dueAt);
    if (Number.isFinite(parsed)) {
      const label =
        match.outcome === "interview" || match.outcome === "interview_rescheduled"
          ? "Scheduled"
          : "Due";
      parts.push(`${label} ${time.format(parsed)}`);
    }
  }
  if (match.place) {
    parts.push(match.place);
  }
  parts.push(`Found ${time.format(Date.parse(match.foundAt))}`);
  return parts.join(" · ");
}

function PossibleMatches({ entries, busy, error, onRegisterCard, onSettle }: {
  entries: readonly PossibleMatchEntry[];
  busy: boolean;
  error: string;
  onRegisterCard: (id: number, node: HTMLLIElement | null) => void;
  onSettle: (match: ReplyCheckPossibleMatch, jobId: number | null) => void;
}) {
  if (!entries.length && !error) return null;
  const activeCount = entries.filter((entry) => entry.kind === "active").length;
  const totalCount = entries.length;
  return (
    <section className="grid gap-2 border-t border-(--surface-panel-border) pt-4">
      <h3 className="font-medium">Replies that could match more than one role</h3>
      {activeCount ? (
        <p className="text-foreground-soft">
          {activeCount === 1
            ? "Nestor couldn’t tell which role this reply was about and left it out of your updates. Assign it to its role, or dismiss it."
            : "Nestor couldn’t tell which role these replies were about and left them out of your updates. Assign each to its role, or dismiss them."}
        </p>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <ol className="grid gap-3 empty:hidden">
        {entries.map((entry, index) => {
          if (entry.kind === "settled") {
            const matchLabel =
              entry.match.title ??
              (entry.match.outcome ? OUTCOME_LABEL[entry.match.outcome] : null);
            return (
              <li
                key={entry.match.id}
                className="flex flex-col items-center justify-center gap-2 rounded-(--radius-field) border border-dashed border-(--surface-panel-border) bg-(--surface-panel) px-4 py-4 text-center text-foreground-soft break-words"
                data-settled-match={entry.action}
                style={entry.minHeight ? { minHeight: `${entry.minHeight}px` } : undefined}
              >
                <span
                  aria-hidden
                  className={
                    entry.action === "assigned"
                      ? "flex size-7 items-center justify-center rounded-full bg-(--success-surface) text-(--success-text)"
                      : "flex size-7 items-center justify-center rounded-full bg-secondary text-foreground-muted"
                  }
                >
                  {entry.action === "dismissed" ? (
                    <X className="size-3.5" />
                  ) : (
                    <Check className="size-3.5" />
                  )}
                </span>
                <div className="grid max-w-md gap-1">
                  <p className="font-medium text-foreground">
                    {entry.action === "assigned" && entry.role
                      ? entry.alreadyMatched
                        ? `Settled · ${entry.role.company} · ${entry.role.title} already showed it`
                        : `Assigned to ${entry.role.company} · ${entry.role.title}`
                      : entry.action === "dismissed"
                        ? matchLabel
                          ? `Dismissed · ${matchLabel}`
                          : "Dismissed"
                        : "Already settled"}
                  </p>
                  {entry.action === "assigned" && entry.match.outcome && !entry.alreadyMatched ? (
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <StatusBadge tone={OUTCOME_BADGE_TONE[entry.match.outcome]}>
                        {OUTCOME_LABEL[entry.match.outcome]}
                      </StatusBadge>
                      <span className="text-xs text-foreground-muted">
                        {entry.match.keepCurrentStatus
                          ? "Logged · stage unchanged"
                          : `→ ${TRACKER_STATUS_LABEL[OUTCOME_TARGET_STATUS[entry.match.outcome]]}`}
                      </span>
                    </div>
                  ) : null}
                  {entry.action === "assigned" && !entry.alreadyMatched ? (
                    <p className="text-xs text-foreground-muted">
                      You can undo this under Application changes.
                    </p>
                  ) : entry.action === "dismissed" ? (
                    <p className="text-xs text-foreground-muted">
                      Later checks won’t list this reply again.
                    </p>
                  ) : null}
                </div>
              </li>
            );
          }
          const { match } = entry;
          const label = match.title ?? (match.outcome ? OUTCOME_LABEL[match.outcome] : null);
          const heading = totalCount > 1 ? `Reply ${index + 1}` : "Reply";
          const name = `${heading.toLowerCase()}${label ? `, ${label}` : ""}`;
          return (
            <li
              key={match.id}
              ref={(node) => onRegisterCard(match.id, node)}
              className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) p-3 break-words"
            >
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
              {match.outcome ? (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={OUTCOME_BADGE_TONE[match.outcome]}>
                    {OUTCOME_LABEL[match.outcome]}
                  </StatusBadge>
                  <span className="text-xs text-foreground-muted">
                    {match.keepCurrentStatus
                      ? "Logs note · keeps current stage"
                      : `→ ${TRACKER_STATUS_LABEL[OUTCOME_TARGET_STATUS[match.outcome]]}`}
                  </span>
                </div>
              ) : (
                <p className="text-xs text-foreground-muted">
                  Found before Nestor kept what replies said. Check your inbox, log it on the right application, then dismiss it here.
                </p>
              )}
              {match.summary ? (
                <p className="text-foreground-soft">{match.summary}</p>
              ) : null}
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
              <p className="text-xs text-foreground-muted">{formatPossibleMatchMeta(match)}</p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function mailboxWarning(
  status: ReplyCheckState["status"] | undefined,
  availability: ReplyCheckState["availability"] | undefined,
) {
  if (availability === "signed_out")
    return "Mailbox check paused — sign in under Browser to resume.";
  if (availability === "ai_unavailable")
    return "AI is unavailable. Check your AI connection in Settings.";
  if (availability === "unavailable")
    return "Mailbox unavailable. Check that you’re signed in under Browser.";
  if (status === "failed" || status === "unavailable")
    return "The last mailbox check couldn’t finish. Try Check replies again.";
  return null;
}

export function ReplyTracking(props: {
  adjacent: boolean;
  mailboxStatus?: ReplyCheckState["status"];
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
  const hasAttention =
    !props.review &&
    (props.updates > 0 || Boolean(props.possibleMatches?.length));
  // Updates can outlast a failed check. Keep them available for review,
  // but give the mailbox problem priority on the trigger.
  const warning = props.review ? null : mailboxWarning(props.mailboxStatus, props.mailboxAvailability);
  const name = props.review
    ? props.updates ? "Review changes" : "Review possible matches"
    : hasAttention
      ? "Reply tracking — updates or possible matches to review"
      : "Reply tracking and changes";
  return (
    <>
      <HintTip content={warning ?? (props.review ? name : hasAttention
        ? "Review email updates and manage automatic reply checks"
        : "Manage automatic reply checks and review changes")}>
        <Button
          aria-haspopup="dialog"
          aria-label={name}
          size={props.review ? "xs" : props.adjacent ? "icon-sm" : "toolbar"}
          variant="outline"
          onClick={() => setOpen(true)}
          className={props.adjacent ? "-ml-px rounded-l-none" : undefined}
        >
          {props.review ? name : props.adjacent ? <ChevronDown aria-hidden /> : <><MailCheck aria-hidden />Reply tracking</>}
          {warning || hasAttention ? (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute -top-1 -right-1 size-2 rounded-full ring-2 ring-background",
                warning ? "bg-(--warning-text)" : "bg-primary-fill",
              )}
            />
          ) : null}
        </Button>
      </HintTip>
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
