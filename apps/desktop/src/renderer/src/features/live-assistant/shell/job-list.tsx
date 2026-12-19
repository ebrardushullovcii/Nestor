import { CalendarDays, ChevronDown, ChevronRight } from "lucide-react";
import { ActiveRound, JobRounds } from "./round-list";
import { PastGroups, GroupLabel } from "../review/history-screen";
import { Dialog } from "@renderer/components/ui/dialog";
import { CalendarPanel } from "../schedule/schedule-calendar";
import { Button } from "@renderer/components/ui/button";
import type { CallWorkspace } from "../state/use-call-workspace";
import { dayKey } from "../schedule/schedule";
import { useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { dateLabel } from "../schedule/schedule";
import type { LiveInterviewEntry } from "@nestor/contracts";
import type { Interviews } from "../state/use-interviews";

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
        placeholder="Search"
        className="pl-8"
        value={schedule.query}
        onChange={(event) => schedule.setQuery(event.target.value)}
      />
    </div>
  );
}

export function InterviewJobs(nav: JobNavigation) {
  const { schedule, selected, session } = nav;
  const [closed, collapse] = useState<number>();
  const expanded = closed === selected ? undefined : selected;
  const inline =
    session &&
    expanded === session.job?.id &&
    schedule.jobs.some((item) => item.job.id === expanded);
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="sticky top-0 z-10 grid gap-1.5 bg-(--sidebar-bg) py-1">
        <SearchCalendar nav={nav} />
        {!inline ? <ActiveRound nav={nav} compact /> : null}
      </div>
      {sections(schedule).map(([label, entries]) =>
        entries.length ? (
          <section className="grid min-w-0 gap-0.5" key={label}>
            <GroupLabel>{label}</GroupLabel>
            {entries.map((entry) => (
              <JobGroup
                key={entry.job.id}
                nav={nav}
                entry={entry}
                expanded={entry.job.id === expanded}
                collapse={collapse}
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
      <PastGroups nav={nav} previous={schedule.past.length > 0} />
    </div>
  );
}

function sections(schedule: Interviews) {
  const grouped: Record<string, LiveInterviewEntry[]> = {
    Today: [],
    Upcoming: [],
    "Awaiting date": [],
    Previous: [],
  };
  for (const entry of schedule.jobs) {
    const date = entry.dueAt ? dayKey(new Date(entry.dueAt)) : null;
    const key =
      date === null
        ? "Awaiting date"
        : date === schedule.today
          ? "Today"
          : date > schedule.today
            ? "Upcoming"
            : "Previous";
    grouped[key]?.push(entry);
  }
  return Object.entries(grouped);
}
function JobGroup({
  nav,
  entry,
  expanded,
  collapse,
}: {
  nav: JobNavigation;
  entry: LiveInterviewEntry;
  expanded: boolean;
  collapse: (job?: number) => void;
}) {
  const { job } = entry;
  const Icon = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="grid min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        title={job.company + " · " + job.title}
        onClick={() => {
          collapse(expanded ? job.id : undefined);
          if (!expanded) nav.open(entry);
        }}
        className={cn(
          "grid min-w-0 rounded-(--radius-button) px-2.5 py-1.5 text-left focus-ring hover:bg-accent",
          expanded && "text-primary",
        )}
      >
        <span className="flex items-center gap-1 min-w-0">
          <span className="truncate flex-1 text-[13px] font-semibold">
            {job.company}
          </span>
          {!expanded && entry.dueAt ? (
            <span className="text-xs text-muted-foreground">
              {dateLabel(entry.dueAt)}
            </span>
          ) : null}
          <Icon className="size-3.5" />
        </span>
        <span className="truncate text-[11.5px] text-muted-foreground">
          {job.title}
        </span>
      </button>
      {expanded ? <JobRounds nav={nav} entry={entry} /> : null}
    </div>
  );
}
function SearchCalendar({ nav }: { nav: JobNavigation }) {
  const [open, show] = useState(false);
  const { schedule } = nav;
  const agenda = (day: number | null) => {
    schedule.setDay(day);
    show(false);
    nav.agenda();
  };
  return (
    <div className="flex min-w-0 items-center gap-1 px-1">
      <InterviewSearch schedule={schedule} />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Interview calendar"
        title="Interview calendar"
        onClick={() => show(true)}
      >
        <CalendarDays />
      </Button>
      {open ? (
        <Dialog
          open
          size="sm"
          title="Interview calendar"
          onClose={() => show(false)}
          footer={
            <Button size="sm" variant="outline" onClick={() => agenda(null)}>
              View schedule
            </Button>
          }
        >
          <CalendarPanel
            schedule={schedule}
            day={schedule.day}
            select={(day) =>
              day === null ? schedule.setDay(null) : agenda(day)
            }
          />
        </Dialog>
      ) : null}
    </div>
  );
}
