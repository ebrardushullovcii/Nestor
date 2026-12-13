import {
  legacyResumePostingResult,
  type DailyRunApplicationState,
  type DailyRunReport,
} from "@nestor/contracts";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { AskAssistantButton } from "@renderer/features/job-finder/assistant/ask-assistant-button";
import { describeFailure } from "@renderer/features/job-finder/lib/describe-failure";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { onApplicationChanges } from "@renderer/features/needs-you/application-changes";
import { DailyPreparationDetails } from "./daily-preparation-details";
import { OpenApplicationNeed } from "../needs-you/open-application-need";

const pageSize = 20;
const labels = {
  uncertain: "Check submission",
  ready: "Ready for review",
  needs_you: "Needs you",
  blocked: "Blocked",
  parked: "Parked",
  failed: "Failed",
  submitting: "Sending",
  running: "Filling",
  queued: "Queued",
  stopped: "Stopped",
  skipped: "Skipped",
  closed: "Closed",
  submitted: "Sent",
} satisfies Record<DailyRunApplicationState, string>;
const statuses = Object.keys(labels) as DailyRunApplicationState[];
const triggers = {
  manual: "Run now",
  scheduled: "Scheduled",
  catch_up: "Catch-up",
};
const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

type Query = {
  cycleId: string;
  offset: number;
  preparationOffset?: number;
  state?: DailyRunApplicationState;
};

function CurrentSteps({ report }: { report: DailyRunReport }) {
  const { applications, questions, files, browserSteps, parked } =
    report.attention;
  const counts = [
    [questions, "question"],
    [files, "file request"],
    [browserSteps, "browser step"],
  ] as const;
  const items = counts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}${count === 1 ? "" : "s"}`);
  const { confirmedAfterRun } = report;
  if (
    !items.length &&
    !parked &&
    !report.sentAfterRun &&
    !confirmedAfterRun
  )
    return null;
  return (
    <div className="grid gap-1 text-foreground-soft" data-daily-run-follow-up>
      {confirmedAfterRun > 0 && (
        <p data-daily-run-confirmed-after>
          Sent during this run, confirmed after it ended · {confirmedAfterRun}
        </p>
      )}
      {report.sentAfterRun > 0 && (
        <p>Sent after this run · {report.sentAfterRun}</p>
      )}
      {items.length > 0 && (
        <p>
          {items.join(" · ")} for {applications}{" "}
          {applications === 1 ? "application" : "applications"}
        </p>
      )}
      {parked > 0 && <p>Parked steps · {parked}</p>}
    </div>
  );
}

export function DailyRunHistory({
  initialCycleId,
  onClose,
}: {
  initialCycleId: string;
  onClose: () => void;
}) {
  useJobFinderOverlayOwnership({ active: true, close: onClose, modal: true });
  const navigate = useNavigate();
  const [query, setQuery] = useState<Query>({
    cycleId: initialCycleId,
    offset: 0,
  });
  const [report, setReport] = useState<DailyRunReport | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<Query | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      const ticket = ++generation;
      try {
        const result = await window.nestor.jobs.run("daily_run_report", {
          ...query,
          limit: pageSize,
        });
        if (disposed || generation !== ticket) return;
        if (!result) {
          setReport(null);
          setError("This run is no longer in history.");
          return;
        }
        const count = query.state
          ? (result.current[query.state] ?? 0)
          : result.total;
        if (query.offset && query.offset >= count) {
          setQuery({
            ...query,
            offset: Math.max(0, Math.ceil(count / pageSize) - 1) * pageSize,
          });
          return;
        }
        if (query.preparationOffset && query.preparationOffset >= result.preparation.total) {
          setQuery({
            ...query,
            preparationOffset: Math.max(0, Math.ceil(result.preparation.total / pageSize) - 1) * pageSize,
          });
          return;
        }
        setReport(result);
        setLoadedQuery(query);
        setError("");
      } catch (cause) {
        if (!disposed && generation === ticket)
          setError(
            describeFailure(cause, { action: "load this run" }).userMessage,
          );
      }
    }
    void read();
    const off = onApplicationChanges(read, () => {
      generation++;
    }, ["move", "stage", "resume"]);
    const stop = window.nestor.dailyRun?.onChange(() => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, 120);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      off();
      stop?.();
    };
  }, [query, revision]);

  const goTo = (cycleId: string | null) => {
    if (!cycleId) return;
    setReport(null);
    setError("");
    setQuery({ cycleId, offset: 0 });
  };
  const changePage = (next: Query) => {
    const preparationOffset = next.preparationOffset ?? query.preparationOffset ?? 0;
    if (
      next.offset === query.offset &&
      next.state === query.state &&
      preparationOffset === (query.preparationOffset ?? 0)
    ) return;
    setQuery({ ...next, preparationOffset });
    setError("");
  };
  const updating = loadedQuery !== query;
  const show = (target: string) => {
    onClose();
    void navigate(target);
  };
  const cycle = report?.cycle;
  const postingNote = cycle?.status === "completed" && cycle.error
    ? legacyResumePostingResult(cycle.error)
    : undefined;
  const count = query.state
    ? (report?.current[query.state] ?? 0)
    : (report?.total ?? 0);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Daily run history"
      size="lg"
      footer={
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={!report?.previousCycleId}
            onClick={() => goTo(report?.previousCycleId ?? null)}
          >
            <ChevronLeft aria-hidden="true" className="size-4" /> Older run
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!report?.nextCycleId}
            onClick={() => goTo(report?.nextCycleId ?? null)}
          >
            Newer run <ChevronRight aria-hidden="true" className="size-4" />
          </Button>
          <Button size="sm" className="ml-auto" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      {error && (
        <div role="alert" className="flex items-center gap-3">
          <span className="text-destructive">{error}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setError("");
              setRevision((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {!error && !report && <p role="status">Loading run…</p>}
      {cycle && report && (
        <div
          className="grid gap-4 text-(length:--text-small)"
          data-daily-run-report={cycle.id}
        >
          <div className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">
                {when.format(new Date(cycle.startedAt))}
              </h3>
              <p className="text-foreground-soft">
                {triggers[cycle.trigger]} · {cycle.status}
              </p>
            </div>
            <div className="grid grid-cols-4 gap-2 rounded-(--radius-control) bg-(--surface-muted) p-3">
              {(
                [
                  ["Found in search", cycle.foundCount],
                  ["Shortlisted", cycle.shortlistedCount],
                  ["Queued", Math.max(cycle.appliedCount, report.total)],
                  [
                    cycle.finishedAt ? "Confirmed sent by run end" : "Sent so far",
                    cycle.sentCount,
                  ],
                ] as const
              ).map(([label, n]) => (
                <div key={label}>
                  <div className="text-lg font-semibold tabular-nums">{n}</div>
                  <div className="text-foreground-soft">{label}</div>
                </div>
              ))}
            </div>
            {report.search && (
              <p data-daily-search-results className="text-foreground-soft">
                {report.search.added.toLocaleString()} new {report.search.added === 1 ? "job" : "jobs"} · {report.search.merged.toLocaleString()} merged · {report.search.alreadySaved.toLocaleString()} already saved.
                {" "}Daily can also pick earlier matches.
              </p>
            )}
            {cycle.needsYouCount > 0 && (
              <p>
                {cycle.finishedAt
                  ? "Applications needing attention at the end of this run"
                  : "Applications needing attention during this run"}{" "}
                · {cycle.needsYouCount}
              </p>
            )}
            {cycle.skippedCapCount > 0 && (
              <p>
                Left for later because of the daily limit ·{" "}
                {cycle.skippedCapCount}
              </p>
            )}
            {cycle.skippedBlockedEmployersCount > 0 && (
              <p>
                Held for an employer limit, site quota or earlier open step ·{" "}
                {cycle.skippedBlockedEmployersCount}
              </p>
            )}
            {report.preparation && (
              <DailyPreparationDetails
                key={cycle.id}
                preparation={report.preparation}
                finished={!!cycle.finishedAt}
                offset={loadedQuery?.preparationOffset ?? 0}
                pageSize={pageSize}
                open={show}
                onPage={(preparationOffset) => changePage({ ...query, preparationOffset })}
                updating={updating}
              />
            )}
            {postingNote ? (
              !report.preparation?.jobs.some((job) =>
                job.reason === postingNote.category && job.detail === postingNote.reason
              ) && (
                <details className="break-words text-foreground-soft">
                  <summary className="focus-ring cursor-pointer">Earlier posting note</summary>
                  <p>{postingNote.reason}</p>
                </details>
              )
            ) : cycle.error ? (
              <p className="break-words text-destructive">{cycle.error}</p>
            ) : null}
            <AskAssistantButton
              className="w-fit max-w-full"
              label="Explain this run"
              onOpen={onClose}
              mention={
                cycle.searchId
                  ? {
                      kind: "run",
                      id: cycle.searchId,
                      label: "This job search",
                    }
                  : undefined
              }
              prompt={`Explain Daily run ${cycle.id}. Check its report and linked search. How many jobs were new, shortlisted, queued and sent during the run? Explain why jobs didn’t reach Apply, separating recorded reasons from current status and missing details. Include later sends, and separate sends made during the run but confirmed after it from sends made after it. Distinguish applications needing attention at the time from current questions, files, browser steps and uncertain submissions. What would improve the next run? Leave everything unchanged.`}
            />
          </div>
          {report.total > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">Applications now</h3>
                {(report.current.ready ?? 0) +
                  (report.current.uncertain ?? 0) +
                  (report.current.needs_you ?? 0) +
                  (report.current.blocked ?? 0) +
                  (report.current.parked ?? 0) >
                  0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => show("/job-finder/actions")}
                  >
                    Open Needs you{" "}
                    <ArrowUpRight className="size-3" aria-hidden="true" />
                  </Button>
                )}
              </div>
              <CurrentSteps report={report} />
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label="Current status"
              >
                {[undefined, ...statuses].map((state) => {
                  const n = state ? (report.current[state] ?? 0) : report.total;
                  if (!n && state !== query.state) return null;
                  return (
                    <Button
                      key={state ?? "all"}
                      size="sm"
                      variant={query.state === state ? "primary" : "outline"}
                      aria-pressed={query.state === state}
                      onClick={() =>
                        changePage({
                          cycleId: cycle.id,
                          offset: 0,
                          ...(state ? { state } : {}),
                        })
                      }
                    >
                      {state ? labels[state] : "All"} {n}
                    </Button>
                  );
                })}
              </div>
              <div className="divide-y divide-(--surface-panel-border)">
                {updating && !error && (
                  <p role="status">Loading applications…</p>
                )}
                {!updating &&
                  report.applications.map((application) => (
                    <div className="flex items-center gap-2" key={application.id}>
                    <button
                      type="button"
                      data-run-application={application.id}
                      className="focus-ring flex w-full items-center gap-3 rounded-(--radius-small) p-2 text-left hover:bg-(--surface-muted)"
                      onClick={() =>
                        show(
                          `/job-finder/applications?jobId=${application.jobId}`,
                        )
                      }
                    >
                      <span className="min-w-0 flex-1 break-words">
                        <span className="block font-medium">
                          {application.title}
                        </span>
                        <span className="block text-foreground-soft">
                          {[application.company, application.location]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      <span>{labels[application.state]}</span>
                      <ArrowUpRight
                        className="size-4 shrink-0 text-foreground-soft"
                        aria-hidden="true"
                      />
                    </button>
                    {["needs_you","blocked","parked"].includes(application.state) ? (
                      <OpenApplicationNeed
                        applicationId={application.id}
                        jobId={application.jobId}
                        label="View steps"
                        onLeave={onClose}
                      />
                    ) : null}
                    </div>
                  ))}
                {!updating && !count && (
                  <p role="status">
                    No applications have this status now. Choose All to see the
                    latest results.
                  </p>
                )}
              </div>
              {!updating && count > pageSize && (
                <div className="flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!query.offset}
                    onClick={() =>
                      changePage({ ...query, offset: query.offset - pageSize })
                    }
                  >
                    Previous page
                  </Button>
                  <span>
                    {query.offset + 1}–
                    {query.offset + report.applications.length} of {count}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={query.offset + pageSize >= count}
                    onClick={() =>
                      changePage({ ...query, offset: query.offset + pageSize })
                    }
                  >
                    Next page
                  </Button>
                </div>
              )}
            </>
          )}
          {cycle.appliedCount > report.total && (
            <p className="text-foreground-soft">
              {report.total
                ? "Some applications from this run have no saved link."
                : "Only totals are available for this run."}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
