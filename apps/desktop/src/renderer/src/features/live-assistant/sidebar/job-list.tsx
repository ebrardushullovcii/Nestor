import { CalendarDays, ChevronDown, ChevronRight } from "lucide-react";
import { ActiveRound, JobRounds } from "./round-list";
import { PastGroups, GroupLabel } from "./past-calls";
import { Button } from "@renderer/components/ui/button";
import type { CallWorkspace } from "../state/use-call-workspace";
import { dayKey } from "../schedule/schedule";
import { useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { rowTime } from "../schedule/schedule";
import type { LiveInterviewEntry } from "@nestor/contracts";
import type { Interviews } from "../state/use-interviews";
import {
  NAV_ROW_DETAIL,
  NAV_ROW_TITLE,
  navRowVariants,
} from "../shell/nav-row";

export type JobNavigation = CallWorkspace["nav"];
export function InterviewSearch({ schedule }: { schedule: Interviews }) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input
        size="toolbar"
        type="search"
        maxLength={400}
        aria-label="Search interviews"
        placeholder="Search by name"
        className="pl-8"
        value={schedule.query}
        onChange={(event) => schedule.setQuery(event.target.value)}
      />
    </div>
  );
}

/** Above the jobs: the search, the calendar, and the call in progress. */
export function JobsTop({ nav }: { nav: JobNavigation }) {
  return (
    <div className="grid min-w-0 gap-1.5 py-1">
      <SearchCalendar nav={nav} />
      <ActiveRound nav={nav} />
    </div>
  );
}

export function InterviewJobs(nav: JobNavigation) {
  const { schedule, selected } = nav;
  const shown = `${nav.opening} ${selected}`;
  const [folded, fold] = useState<string>();
  const expanded = folded === shown ? undefined : selected;
  const grouped = sections(schedule);
  return (
    <div className="grid min-w-0 gap-0.5">
      {Object.entries(grouped).map(([label, entries]) =>
        entries.length ? (
          <section className="grid min-w-0 gap-0.5" key={label}>
            <GroupLabel>{label}</GroupLabel>
            {entries.map((entry) => (
              <JobGroup
                key={entry.job.id}
                nav={nav}
                entry={entry}
                expanded={entry.job.id === expanded}
                fold={() => fold(shown)}
              />
            ))}
          </section>
        ) : null,
      )}
      {!schedule.jobs.length && schedule.status === "error" ? (
        <Button size="xs" variant="ghost" onClick={schedule.refresh}>
          Retry loading interviews
        </Button>
      ) : null}
      <PastGroups nav={nav} previous={grouped.Previous.length > 0} />
    </div>
  );
}

function sections(schedule: Interviews) {
  const grouped = {
    Today: [] as LiveInterviewEntry[],
    Upcoming: [] as LiveInterviewEntry[],
    "No date yet": [] as LiveInterviewEntry[],
    Previous: [] as LiveInterviewEntry[],
  };
  for (const entry of schedule.jobs) {
    const date = entry.dueAt ? dayKey(new Date(entry.dueAt)) : null;
    const key =
      date === null
        ? "No date yet"
        : date === schedule.today
          ? "Today"
          : date > schedule.today
            ? "Upcoming"
            : "Previous";
    grouped[key].push(entry);
  }
  return grouped;
}
function JobGroup({
  nav,
  entry,
  expanded,
  fold,
}: {
  nav: JobNavigation;
  entry: LiveInterviewEntry;
  expanded: boolean;
  /** Closes the company until something is opened again. */
  fold: () => void;
}) {
  const { job } = entry;
  const Icon = expanded ? ChevronDown : ChevronRight;
  return (
    <div data-company className="grid min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        title={job.company + " · " + job.title}
        onClick={() => (expanded ? fold() : nav.open(entry))}
        className={cn(
          navRowVariants({ size: "job" }),
          expanded && "text-primary",
        )}
      >
        <span className="flex items-center gap-1 min-w-0">
          <span className={cn(NAV_ROW_TITLE, "flex-1")}>{job.company}</span>
          {!expanded && entry.dueAt ? (
            <span className="text-xs text-muted-foreground">
              {rowTime(entry.dueAt, nav.schedule.today)}
            </span>
          ) : null}
          <Icon className="size-3.5" />
        </span>
        <span className={NAV_ROW_DETAIL}>{job.title}</span>
      </button>
      {expanded ? <JobRounds nav={nav} entry={entry} /> : null}
    </div>
  );
}
function SearchCalendar({ nav }: { nav: JobNavigation }) {
  return (
    <div className="flex min-w-0 items-center gap-1 px-1">
      <InterviewSearch schedule={nav.schedule} />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Schedule"
        title="Schedule"
        aria-current={nav.showingSchedule ? "page" : undefined}
        className="aria-[current]:bg-(--nav-active-surface) aria-[current]:text-(--nav-active-foreground)"
        onClick={() => nav.agenda(null)}
      >
        <CalendarDays />
      </Button>
    </div>
  );
}
