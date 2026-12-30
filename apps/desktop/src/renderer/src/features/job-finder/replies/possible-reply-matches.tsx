import {
  TRACKER_STATUS_LABEL,
  type ReplyCheckOutcome,
  type ReplyCheckPossibleMatch,
  type TrackerStatus,
} from "@nestor/contracts";
import { Check, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { StatusBadge } from "../shared/status-badge";
import type { BadgeTone } from "../shared/job-finder-types";
import type { SettledMatch, PossibleMatchEntry } from "./reply-review-types";
import { time } from "./reply-change-history";

function SettledPossibleMatch({ entry }: { entry: SettledMatch }) {
  const matchLabel =
    entry.match.title ??
    (entry.match.outcome ? OUTCOME_LABEL[entry.match.outcome] : null);
  return (
    <li
      key={entry.match.id}
      className="flex flex-col items-center justify-center gap-2 rounded-(--radius-field) border border-dashed border-(--surface-panel-border) bg-(--surface-panel) px-4 py-4 text-center text-foreground-soft break-words"
      data-settled-match={entry.action}
      style={
        entry.minHeight ? { minHeight: `${entry.minHeight}px` } : undefined
      }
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
        {entry.action === "assigned" &&
        entry.match.outcome &&
        !entry.alreadyMatched ? (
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

function ActivePossibleMatch({
  match,
  index,
  totalCount,
  busy,
  onRegisterCard,
  onSettle,
}: {
  match: ReplyCheckPossibleMatch;
  index: number;
  totalCount: number;
  busy: boolean;
  onRegisterCard: (id: number, node: HTMLLIElement | null) => void;
  onSettle: (match: ReplyCheckPossibleMatch, jobId: number | null) => void;
}) {
  const label =
    match.title ?? (match.outcome ? OUTCOME_LABEL[match.outcome] : null);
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
          {heading}
          {label ? ` · ${label}` : ""}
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
          Found before Nestor kept what replies said. Check your inbox, log it
          on the right application, then dismiss it here.
        </p>
      )}
      {match.summary ? (
        <p className="text-foreground-soft">{match.summary}</p>
      ) : null}
      <ul className="grid gap-1">
        {match.roles.map(({ jobId, title, company }) => (
          <li key={jobId} className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              {company} · {title}
            </span>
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
      <p className="text-xs text-foreground-muted">
        {formatPossibleMatchMeta(match)}
      </p>
    </li>
  );
}

const dayOnly = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});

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
        match.outcome === "interview" ||
        match.outcome === "interview_rescheduled"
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

export function PossibleMatches({
  entries,
  busy,
  error,
  onRegisterCard,
  onSettle,
}: {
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
      <h3 className="font-medium">
        Replies that could match more than one role
      </h3>
      {activeCount ? (
        <p className="text-foreground-soft">
          {activeCount === 1
            ? "Nestor couldn’t tell which role this reply was about and left it out of your updates. Assign it to its role, or dismiss it."
            : "Nestor couldn’t tell which role these replies were about and left them out of your updates. Assign each to its role, or dismiss them."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <ol className="grid gap-3 empty:hidden">
        {entries.map((entry, index) =>
          entry.kind === "settled" ? (
            <SettledPossibleMatch entry={entry} key={entry.match.id} />
          ) : (
            <ActivePossibleMatch
              busy={busy}
              index={index}
              key={entry.match.id}
              match={entry.match}
              onRegisterCard={onRegisterCard}
              onSettle={onSettle}
              totalCount={totalCount}
            />
          ),
        )}
      </ol>
    </section>
  );
}
