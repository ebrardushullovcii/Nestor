import type { ApplicationRow } from "@nestor/contracts";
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

export type AnswerFollowUp = {
  recipients: readonly AnswerRecipient[];
  setRecipients: (roles: AnswerRecipient[], undoId: number | null) => void;
  onUndo?: (undoId: number) => void;
  dismiss: (shown: readonly AnswerRecipient[]) => void;
};

type Props = {
  recipients: readonly AnswerRecipient[];
  compact?: boolean;
  onDismiss?: () => void;
  onLeave?: () => void;
};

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
    return { role, row, resumed };
  });
  const awaitingApproval = applications.filter(
    ({ row }) => row?.state === "queued" && row.resumeApprovalRequired,
  ).length;
  const queued = applications.filter(
    ({ row }) => row?.state === "queued" && !row.resumeApprovalRequired,
  ).length;
  const resumedCount = applications.filter((item) => item.resumed).length;
  // Leave room for unanswered questions. The full progress list stays
  // available in place, and opens by default once the inbox is clear.
  // While another question is open, a batch of identical queued states
  // needs just one line. A running or blocked form still gets its own row.
  const summaryOnly = compact && queued > 1 && queued === applications.length && !expanded;
  const rowLimit = summaryOnly ? 0 : compact ? 1 : PROGRESS_ROWS_SHOWN;
  const hidden = expanded
    ? 0
    : Math.max(0, applications.length - rowLimit);
  const shownRows = hidden ? applications.slice(0, rowLimit) : applications;
  return (
    <section
      data-answer-progress
      aria-label="Applications continued from Needs you"
      className="grid min-w-0 gap-2 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <div className={summaryOnly ? "flex flex-1 flex-wrap gap-x-3" : undefined}>
          <h4 className="font-medium">Applications continued from Needs you</h4>
          {rows && recipients.length > 1 ? (
            <p className="text-foreground-muted" data-answer-progress-summary>
              {[
                `${recipients.length.toLocaleString()} applications`,
                queued ? `${queued.toLocaleString()} queued` : null,
                awaitingApproval ? `${awaitingApproval.toLocaleString()} awaiting resume approval` : null,
                resumedCount
                  ? `${resumedCount.toLocaleString()} resumed automatically`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </div>
        {summaryOnly ? (
          <Button aria-expanded={false} size="sm" variant="ghost" onClick={() => setExpanded(true)}>
            Show all {applications.length.toLocaleString()}
          </Button>
        ) : null}
        {onDismiss ? (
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
          {shownRows.map(({ role, row, resumed }) => {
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
                  <span className="font-medium">
                    {review
                      ? "Answer saved. Approve the resume to continue."
                      : row?.state === "queued"
                      ? "Queued for Apply"
                      : row?.state === "running"
                        ? row.modelWait
                          ? `${MODEL_WAIT_WORDS[row.modelWait].detail}…`
                          : "Filling in application…"
                        : (status?.text ?? "Application no longer available.")}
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
      {!summaryOnly && rows && applications.length > rowLimit ? (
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
