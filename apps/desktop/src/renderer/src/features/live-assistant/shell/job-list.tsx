import { Search } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { dateLabel } from "../session/schedule";
import type { LiveInterviewEntry } from "@nestor/contracts";
import type { Interviews } from "../state/use-interviews";

export type JobNavigation = {
  schedule: Interviews;
  selected: number | undefined;
  active: boolean;
  currentRound: LiveInterviewEntry | undefined;
  open: (entry?: LiveInterviewEntry) => void;
};

export function InterviewSearch({ schedule }: { schedule: Interviews }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input
        size="toolbar"
        type="search"
        aria-label="Search interviews"
        placeholder="Search interviews"
        className="pl-8"
        value={schedule.query}
        onChange={(event) => schedule.setQuery(event.target.value)}
      />
    </div>
  );
}

export function InterviewJobs({
  schedule,
  selected,
  currentRound,
  open,
  active,
}: JobNavigation) {
  return (
    <div className="mt-3 grid min-w-0 gap-1 border-t border-(--border-subtle) pt-3">
      <div className="sticky top-0 z-10 grid gap-3 bg-(--sidebar-bg) px-1 pb-1">
        <InterviewSearch schedule={schedule} />
        <h2 className="px-1.5 text-xs font-medium text-muted-foreground">
          Interview jobs · {schedule.jobs.length}
        </h2>
      </div>
      {schedule.jobs.map((next) => {
        const entry =
          currentRound?.job.id === next.job.id && !schedule.query
            ? currentRound
            : next;
        const { job, dueAt } = entry;
        const current = job.id === selected;
        return (
          <button
            key={job.id}
            type="button"
            aria-current={current ? "page" : undefined}
            title={job.company + " · " + job.title}
            disabled={active && !current}
            onClick={() => open(entry)}
            className={cn(
              "grid min-w-0 gap-0.5 rounded-(--radius-button) px-2.5 py-2 text-left focus-ring enabled:hover:bg-accent disabled:opacity-50",
              current &&
                "selected-bar bg-(--nav-active-surface) text-(--nav-active-foreground)",
            )}
          >
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="flex-1 truncate text-sm font-medium">
                {job.company}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {dateLabel(dueAt)}
              </span>
            </span>
            <span className="truncate text-xs text-foreground-soft">
              {job.title}
            </span>
          </button>
        );
      })}
      {!schedule.jobs.length ? (
        <p className="px-2.5 text-xs leading-5 text-muted-foreground">
          {schedule.status === "error"
            ? "Schedule unavailable."
            : schedule.query
              ? "No matching jobs."
              : "Interviews from Job Finder appear here."}
        </p>
      ) : null}
    </div>
  );
}
