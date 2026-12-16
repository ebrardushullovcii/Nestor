import type {
  ApplicationRow,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { Button } from "@renderer/components/ui/button";
import { applicationOutcome } from "../applications/application-outcome";
import { MODEL_WAIT_WORDS } from "../applications/tracker-format";
import { savedJobHref } from "../job-finder/lib/job-finder-route-hrefs";
import { onApplicationChanges } from "./application-changes";
import { applicationNeedRoute } from "./triage-format";

export type AnswerRecipient = Pick<
  ApplicationRow,
  "id" | "jobId" | "title" | "company"
> & { progressId?: number; startedAttempt?: number | null };

/** The question an answer was saved for and the value saved. */
export type AnsweredWith = { question: string; value: string };

/**
 * What an Undo could not take back: forms that had already started with the
 * answer keep it. Shown beside those applications so it can be reviewed.
 */
export type RetainedAnswer = AnsweredWith & {
  undoId: number;
  applicationIds: ReadonlySet<number>;
};

export type UndoOutcome = Pick<
  NeedsYouTriageCommandOutput<"undo_needs_you_bulk">,
  "changed" | "alreadyResumed"
>;

export type AnswerFollowUp = {
  recipients: readonly AnswerRecipient[];
  setRecipients: (
    roles: AnswerRecipient[],
    undoId: number | null,
    answered?: AnsweredWith,
  ) => void;
  onUndo?: (undoId: number, outcome?: UndoOutcome) => void;
  dismiss: (shown: readonly AnswerRecipient[]) => void;
  retained?: RetainedAnswer | null;
};

type Props = {
  recipients: readonly AnswerRecipient[];
  compact?: boolean;
  onDismiss?: () => void;
  onLeave?: () => void;
  retained?: RetainedAnswer | null | undefined;
};

/** A multi-select answer is kept as its exact options; show them as a list. */
export function answerValueText(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every((entry) => typeof entry === "string")
      )
        return parsed.join(", ");
    } catch {
      // Not a list: shown as written.
    }
  }
  return trimmed.replace(/\s+/gu, " ");
}

/** Rows shown before "Show all": the list grows with the page, never in a
 * small scroll box of its own that cuts rows off beside empty space. */
export const PROGRESS_ROWS_SHOWN = 6;

// Saving an answer says nothing about whether the form was filled or sent.
// Read only the exact applications that received this answer.
export function AnswerProgress(props: Props) {
  const progress = useAnswerProgress(props.recipients);
  if (!props.recipients.length || !window.nestor.jobFinder?.applicationsForJobs)
    return null;
  return <AnswerProgressRows {...props} {...progress} />;
}

export function useAnswerProgress(recipients: Props["recipients"] | null) {
  const [latest, setLatest] = useState<{
    recipients: Props["recipients"];
    rows: Map<number, ApplicationRow> | null;
  }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!recipients?.length || !window.nestor.jobFinder?.applicationsForJobs) {
      setLatest(undefined);
      return;
    }
    const jobs = new Set(recipients.map((role) => role.jobId));
    const ids = [...jobs];
    let revision = 0;
    const read = async () => {
      const own = ++revision;
      try {
        const rows = new Map<number, ApplicationRow>();
        // The read bridge accepts 200 jobs at a time, including on a bulk save.
        for (let start = 0; start < ids.length; start += 200) {
          const batch = await window.nestor.jobFinder.applicationsForJobs({
            jobIds: ids.slice(start, start + 200),
          });
          if (own !== revision) return;
          for (const row of batch) rows.set(row.id, row);
        }
        setLatest({ recipients, rows });
      } catch {
        if (own === revision) setLatest({ recipients, rows: null });
      }
    };
    const stop = onApplicationChanges(
      read,
      () => revision++,
      ["move", "undo", "stage", "resume", "application_progress"],
      jobs,
    );
    void read();
    return () => {
      revision++;
      stop();
    };
  }, [recipients, retry]);

  return {
    rows: latest?.recipients === recipients ? latest.rows : undefined,
    retry: () => setRetry((value) => value + 1),
  };
}

export function AnswerProgressRows({
  recipients,
  rows,
  retry,
  onLeave,
  onDismiss,
  compact,
  retained,
}: Props & ReturnType<typeof useAnswerProgress>) {
  const navigate = useNavigate();
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const navigation = useRef(0);
  useEffect(() => {
    setError(false);
    return () => {
      navigation.current++;
    };
  }, [recipients]);
  if (rows === undefined)
    return (
      <LoadingPlaceholder>
        <p role="status">Checking applications…</p>
      </LoadingPlaceholder>
    );

  const open = async (
    role: AnswerRecipient,
    { state, resumeApprovalRequired }: ApplicationRow,
  ) => {
    const action = ++navigation.current;
    setError(false);
    let to = `/job-finder/applications?jobId=${role.jobId}`;
    if (state === "queued" && resumeApprovalRequired) {
      to = savedJobHref(role.jobId, "shortlisted");
    } else if (state === "needs_you" || state === "blocked") {
      try {
        const steps = await window.nestor.needsYou.run("application_needs", {
          id: role.id,
        });
        if (action !== navigation.current) return;
        to = applicationNeedRoute(steps, role.id) ?? to;
      } catch {
        if (action === navigation.current) setError(true);
        return;
      }
    }
    onLeave?.();
    void navigate(to);
  };
  const applications = recipients.map((role) => {
    const record = rows?.get(role.id);
    const row = record?.jobId === role.jobId ? record : undefined;
    const resumed =
      role.startedAttempt != null && role.startedAttempt === row?.attempt;
    // Undo could not reach a form that had already started with the answer.
    const kept = Boolean(
      row && role.startedAttempt != null && retained?.applicationIds.has(role.id),
    );
    return { role, row, resumed, kept };
  });
  const keptApplications = applications.filter((item) => item.kept);
  const keptValue = retained ? answerValueText(retained.value) : "";
  const awaitingApproval = applications.filter(
    ({ row }) => row?.state === "queued" && row.resumeApprovalRequired,
  ).length;
  const queued = applications.filter(
    ({ row }) => row?.state === "queued" && !row.resumeApprovalRequired,
  ).length;
  const resumedCount = applications.filter((item) => item.resumed).length;
  const describeRowStatus = (row: ApplicationRow | undefined) => {
    const status = row && applicationOutcome(row);
    const review = row?.state === "queued" && row.resumeApprovalRequired;
    return review
      ? "Answer saved. Approve the resume to continue."
      : row?.state === "queued"
        ? "Queued for Apply"
        : row?.state === "running"
          ? row.modelWait
            ? `${MODEL_WAIT_WORDS[row.modelWait].detail}…`
            : "Filling in application…"
          : (status?.text ?? "Application no longer available.");
  };
  // Leave room above the fold for open Needs you questions: collapse to a
  // single summary bar with counts and 1-click expand while open work waits,
  // and open by default once the inbox is clear.
  const summaryOnly = Boolean(compact && rows !== null && !expanded);
  const rowLimit = summaryOnly ? 0 : PROGRESS_ROWS_SHOWN;
  const hidden = expanded
    ? 0
    : Math.max(0, applications.length - rowLimit);
  const shownRows = hidden ? applications.slice(0, rowLimit) : applications;
  const summaryParts =
    rows && recipients.length > 1
      ? [
          `${recipients.length.toLocaleString()} applications`,
          queued ? `${queued.toLocaleString()} queued` : null,
          awaitingApproval
            ? `${awaitingApproval.toLocaleString()} awaiting resume approval`
            : null,
          resumedCount
            ? `${resumedCount.toLocaleString()} resumed automatically`
            : null,
        ].filter(Boolean)
      : [];
  const singleCompact =
    summaryOnly && rows && applications.length === 1
      ? {
          label: [applications[0]!.role.company, applications[0]!.role.title]
            .filter(Boolean)
            .join(" · "),
          status: describeRowStatus(applications[0]!.row),
        }
      : null;
  const firstKept = keptApplications[0];
  // One press from the bar to the running form that kept the earlier answer.
  const keptLink =
    summaryOnly && firstKept?.row ? (
      <Button
        size="sm"
        variant="outline"
        data-answer-retained-open={firstKept.role.id}
        onClick={() => {
          if (keptApplications.length === 1) void open(firstKept.role, firstKept.row!);
          else setExpanded(true);
        }}
      >
        {keptApplications.length === 1
          ? "Review kept answer"
          : `Review ${keptApplications.length.toLocaleString()} kept answers`}
      </Button>
    ) : null;
  // One application: the kept value joins its status line, never a third row.
  const keptInline = Boolean(singleCompact && keptApplications.length === 1);
  const keptSummary =
    summaryOnly && firstKept && !keptInline ? (
      <span
        className="min-w-0 max-w-full truncate text-xs text-foreground-muted"
        data-answer-retained-summary
        title={`Undo kept “${keptValue}” on ${keptApplications.length === 1 ? [firstKept.role.company, firstKept.role.title].filter(Boolean).join(" · ") : `${keptApplications.length} running forms`}`}
      >
        <span className="font-medium text-foreground">
          Kept “{keptValue}”
        </span>{" "}
        on{" "}
        {keptApplications.length === 1
          ? firstKept.role.company || firstKept.role.title
          : `${keptApplications.length.toLocaleString()} running forms`}
      </span>
    ) : null;
  return (
    <section
      data-answer-progress
      data-answer-progress-compact={summaryOnly ? "true" : undefined}
      aria-label="Applications continued from Needs you"
      className={
        summaryOnly
          ? "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-2 text-sm"
          : "grid min-w-0 gap-2 text-sm"
      }
    >
      <div
        className={
          summaryOnly
            ? "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
            : "flex items-center justify-between gap-2"
        }
      >
        <div
          className={
            summaryOnly
              ? "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
              : undefined
          }
        >
          <h4 className="font-medium">Applications continued from Needs you</h4>
          {singleCompact ? (
            <p
              // One row: the role name gives way first, so a kept value never
              // adds a line to the folded bar.
              className="flex min-w-0 items-baseline gap-x-1.5 text-xs text-foreground-muted"
              data-answer-application={applications[0]!.role.id}
              data-answer-progress-summary
            >
              <span className="min-w-0 truncate">{singleCompact.label}</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0 whitespace-nowrap font-medium text-foreground">
                {singleCompact.status}
              </span>
              {keptInline ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className="max-w-64 shrink-0 truncate font-medium text-foreground"
                    data-answer-retained-summary
                    title={`Undo didn’t reach this form: it kept “${keptValue}”`}
                  >
                    Kept “{keptValue}”
                  </span>
                </>
              ) : null}
            </p>
          ) : rows && recipients.length > 1 ? (
            <p
              className={
                summaryOnly
                  ? "text-xs text-foreground-muted"
                  : "text-foreground-muted"
              }
              data-answer-progress-summary
            >
              {summaryParts.join(" · ")}
            </p>
          ) : null}
          {keptSummary}
        </div>
        {summaryOnly ? (
          <div className="flex shrink-0 items-center gap-1">
            {keptLink}
            <Button
              aria-expanded={false}
              size="sm"
              variant="ghost"
              onClick={() => setExpanded(true)}
            >
              {applications.length === 1
                ? "Show"
                : `Show all ${applications.length.toLocaleString()}`}
            </Button>
            {onDismiss ? (
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                Dismiss
              </Button>
            ) : null}
          </div>
        ) : onDismiss ? (
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        ) : null}
      </div>
      {summaryOnly ? null : rows === null ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          Couldn’t check application progress.
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : (
        <ul className="grid min-w-0 gap-2" aria-live="polite">
          {shownRows.map(({ role, row, resumed, kept }) => {
            const status = row && applicationOutcome(row);
            const review = row?.state === "queued" && row.resumeApprovalRequired;
            const step = row?.state === "needs_you" || row?.state === "blocked";
            const label = [role.company, role.title]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                key={role.id}
                data-answer-application={role.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-2"
              >
                <div className="grid min-w-0 flex-1 basis-44 break-words">
                  <span className="text-foreground-muted">{label}</span>
                  {resumed ? (
                    <span
                      className="text-foreground-muted text-xs"
                      data-answer-resumed
                    >
                      Resumed automatically after an answer
                    </span>
                  ) : null}
                  {kept && retained ? (
                    <span
                      className="text-xs text-foreground"
                      data-answer-retained={role.id}
                    >
                      Undo didn’t reach this form: it had already started
                      with your earlier answer to {retained.question}:{" "}
                      <span className="font-medium">“{keptValue}”</span>
                    </span>
                  ) : null}
                  <span className="font-medium">
                    {describeRowStatus(row)}
                  </span>
                </div>
                {row ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void open(role, row)}
                  >
                    {review
                      ? "Review in Shortlisted"
                      : step
                      ? "View next step"
                      : kept
                        ? "Review kept answer"
                        : status?.review
                        ? "Review application"
                        : "View application"}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {!summaryOnly && rows && (compact || applications.length > rowLimit) ? (
        <Button
          aria-expanded={expanded}
          className="justify-self-start"
          onClick={() => setExpanded(!expanded)}
          size="sm"
          variant="ghost"
        >
          {hidden
            ? `Show all ${applications.length.toLocaleString()}`
            : "Show fewer"}
        </Button>
      ) : null}
      {error && (
        <p role="alert">
          Couldn’t open the next step. Try again or open Needs you.
        </p>
      )}
    </section>
  );
}
