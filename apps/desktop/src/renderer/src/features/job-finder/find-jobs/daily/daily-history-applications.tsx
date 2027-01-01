import {
  type DailyRunApplicationState,
  type DailyRunReport,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ArrowUpRight } from "lucide-react";
import { OpenApplicationNeed } from "../../shared/notices/open-application-need";
import type { useDailyHistory } from "./use-daily-history";
import { pageSize } from "./use-daily-history";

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
  if (!items.length && !parked && !report.sentAfterRun && !confirmedAfterRun)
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

export function renderDailyApplications(input: {
  show: (target: string) => void;
  cycle: DailyRunReport["cycle"];
  onClose: () => void;
  history: Omit<ReturnType<typeof useDailyHistory>, "report">;
  report: DailyRunReport;
}) {
  const { show, cycle, onClose, report } = input;
  const { query, error, changePage, updating } = input.history;
  const count = query.state
    ? (report?.current[query.state] ?? 0)
    : (report?.total ?? 0);
  return (
    report.total > 0 && (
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
              variant="ghost"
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
                variant={query.state === state ? "soft" : "ghost"}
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
          {updating && !error && <p role="status">Loading applications…</p>}
          {!updating &&
            report.applications.map((application) => (
              <div className="flex items-center gap-2" key={application.id}>
                <button
                  type="button"
                  data-run-application={application.id}
                  className="focus-ring flex w-full items-center gap-3 rounded-(--radius-small) p-2 text-left hover:bg-(--surface-muted)"
                  onClick={() =>
                    show(`/job-finder/applications?jobId=${application.jobId}`)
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
                {["needs_you", "blocked", "parked"].includes(
                  application.state,
                ) ? (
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
              No applications have this status now. Choose All to see the latest
              results.
            </p>
          )}
        </div>
        {!updating && count > pageSize && (
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={!query.offset}
              onClick={() =>
                changePage({ ...query, offset: query.offset - pageSize })
              }
            >
              Previous page
            </Button>
            <span>
              {query.offset + 1}–{query.offset + report.applications.length} of{" "}
              {count}
            </span>
            <Button
              variant="ghost"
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
    )
  );
}
