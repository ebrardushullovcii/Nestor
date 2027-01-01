import {
  legacyResumePostingResult,
  type DailyRunReport,
} from "@nestor/contracts";
import { AskAssistantButton } from "../../shared/tools/ask-assistant-button";
import { DailyPreparationDetails } from "./daily-preparation-details";
import { formatFindJobsTime } from "../find-jobs-time";
import type { useDailyHistory } from "./use-daily-history";
import { pageSize } from "./use-daily-history";

const triggers = {
  manual: "Run now",
  scheduled: "Scheduled",
  catch_up: "Catch-up",
};
export function renderDailyHistorySummary(input: {
  show: (target: string) => void;
  cycle: DailyRunReport["cycle"];
  onClose: () => void;
  history: Omit<ReturnType<typeof useDailyHistory>, "report">;
  report: DailyRunReport;
}) {
  const { show, cycle, onClose, report } = input;
  const { query, loadedQuery, changePage, updating } = input.history;
  const postingNote =
    cycle?.status === "completed" && cycle.error
      ? legacyResumePostingResult(cycle.error)
      : undefined;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          <time dateTime={cycle.startedAt}>
            {formatFindJobsTime(cycle.startedAt)}
          </time>
        </h3>
        <p className="text-foreground-soft">
          {triggers[cycle.trigger]} · {cycle.status}
        </p>
      </div>
      <div className="grid grid-cols-4 gap-2 rounded-(--radius-control) bg-(--surface-well) p-3">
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
          {report.search.added.toLocaleString()} new{" "}
          {report.search.added === 1 ? "job" : "jobs"} ·{" "}
          {report.search.merged.toLocaleString()} merged ·{" "}
          {report.search.alreadySaved.toLocaleString()} already saved. Daily can
          also pick earlier matches.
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
          Left for later because of the daily limit · {cycle.skippedCapCount}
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
          onPage={(preparationOffset) =>
            changePage({ ...query, preparationOffset })
          }
          updating={updating}
        />
      )}
      {postingNote ? (
        !report.preparation?.jobs.some(
          (job) =>
            job.reason === postingNote.category &&
            job.detail === postingNote.reason,
        ) && (
          <details className="break-words text-foreground-soft">
            <summary className="focus-ring cursor-pointer">
              Earlier posting note
            </summary>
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
  );
}
