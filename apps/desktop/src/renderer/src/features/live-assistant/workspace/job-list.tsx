import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Search,
  AudioLines,
  CirclePause,
} from "lucide-react";
import { useState } from "react";
import type { LiveInterviewEntry, LiveSession } from "@nestor/contracts";
import { cva } from "class-variance-authority";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { formatDateTime } from "@renderer/lib/format-date";
import {
  EARLIER,
  PastGroups,
  GroupLabel,
  SavedCall,
  MoreCalls,
} from "./past-calls";
import { dayKey, rowTime, entryKey } from "../schedule/round-entries";
import type { Interviews } from "./use-interviews";
import {
  NAV_ROW_DETAIL,
  NAV_ROW_TITLE,
  navRowVariants,
  AddRound,
  ROUNDS,
  useOpenRowInView,
} from "./sidebar-rows";
import type { JobNavigation } from "./use-call-workspace";
import { callLook } from "../readiness/hearing";
import { CallDot } from "../popup/call-dot";
import { useHistory } from "../review/use-history";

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
      {nav.namedDraft ? (
        <button
          type="button"
          className={navRowVariants({
            size: "job",
            selected: nav.selectedKey === "",
          })}
          aria-current={nav.selectedKey === "" ? "page" : undefined}
          title={nav.namedDraft}
          onClick={() => nav.open()}
        >
          <span className={NAV_ROW_TITLE}>{nav.namedDraft}</span>
          <span className={NAV_ROW_DETAIL}>Prep draft</span>
        </button>
      ) : null}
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
      <PastGroups nav={nav} previous={grouped[EARLIER].length > 0} />
    </div>
  );
}

function sections(schedule: Interviews) {
  const grouped = {
    Today: [] as LiveInterviewEntry[],
    Upcoming: [] as LiveInterviewEntry[],
    "No date yet": [] as LiveInterviewEntry[],
    [EARLIER]: [] as LiveInterviewEntry[],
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
            : EARLIER;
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
              {rowTime(entry, nav.schedule.now)}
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
    <div className="flex min-w-0 items-center gap-1">
      <InterviewSearch schedule={nav.schedule} />
      <HintTip content="Schedule">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Schedule"
          aria-current={nav.showingSchedule ? "page" : undefined}
          className="aria-[current]:bg-(--nav-active-surface) aria-[current]:text-(--nav-active-foreground)"
          onClick={() => nav.agenda(null)}
        >
          <CalendarDays />
        </Button>
      </HintTip>
    </div>
  );
}

/** The call in progress, pinned at the top of the sidebar; its icon is amber while paused. */
const activeRoundVariants = cva(
  "flex w-full items-center gap-1.5 border border-(--surface-panel-border) py-2 font-medium",
  {
    variants: {
      look: {
        // Only the icon: amber words are too faint on the selected row.
        warning: "text-foreground [&>svg]:text-(--warning-text)",
        quiet: "text-foreground",
        heard: "text-primary",
      },
    },
    defaultVariants: { look: "heard" },
  },
);
function ActiveRound({ nav }: { nav: JobNavigation }) {
  const { session, status } = nav;
  if (!session) return null;
  const paused = session.status === "paused";
  const Icon = paused ? CirclePause : AudioLines;
  const title = [session.job?.company, session.title, status]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      title={"Return to call · " + title}
      aria-label="Current call"
      aria-description={title}
      aria-current={nav.showingLive ? "page" : undefined}
      onClick={() => nav.open()}
      className={cn(
        navRowVariants({ selected: nav.showingLive }),
        activeRoundVariants({ look: callLook(status) }),
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="grid min-w-0 flex-1">
        <span className={NAV_ROW_TITLE}>{session.title}</span>
        {session.job ? (
          <span className="truncate font-normal">{session.job.company}</span>
        ) : null}
        <span className="flex items-center gap-1.5 font-normal">
          <CallDot status={status} />
          {status}
        </span>
      </span>
    </button>
  );
}

type Row =
  | { item: LiveInterviewEntry; at: number }
  | { call: LiveSession; at: number };
function timeline(
  nav: JobNavigation,
  jobId: number,
  calls: readonly LiveSession[],
) {
  const saved = new Set(calls.map((call) => call.roundKey));
  // The call in progress stands at the top of the sidebar.
  saved.add(nav.session?.roundKey);
  const entries = nav.schedule.matched.filter(
    (item) => item.job.id === jobId && !saved.has(entryKey(item)),
  );
  const rows: Row[] = entries.map((item) => ({
    item,
    at: item.dueAt ? Date.parse(item.dueAt) : Infinity,
  }));
  for (const call of calls)
    if (call.endedAt) rows.push({ call, at: Date.parse(call.startedAt) });
  return rows.sort((a, b) => a.at - b.at);
}
function JobRounds({
  nav,
  entry,
}: {
  nav: JobNavigation;
  entry: LiveInterviewEntry;
}) {
  const history = useHistory(
    { job: entry.job, historyVersion: nav.historyVersion },
    nav.schedule.query,
  );
  const rows = timeline(nav, entry.job.id, history.sessions ?? []);
  const list = useOpenRowInView(
    nav.opening,
    !!history.sessions || history.failed,
  );
  return (
    <div ref={list} className={ROUNDS}>
      <MoreCalls history={history} />
      {rows.map((item) =>
        "call" in item ? (
          <SavedCall
            key={item.call.id}
            call={item.call}
            nav={nav}
            among={history.sessions ?? []}
          />
        ) : (
          <ScheduledRound
            key={entryKey(item.item)}
            item={item.item}
            nav={nav}
          />
        ),
      )}
      <AddRound job={entry.job} add={nav.add} />
    </div>
  );
}
function ScheduledRound({
  nav,
  item,
}: {
  nav: JobNavigation;
  item: LiveInterviewEntry;
}) {
  const key = entryKey(item);
  const label = rowTime(item, nav.schedule.now);
  const selected = nav.selectedKey === key;
  return (
    <button
      type="button"
      aria-current={selected ? "page" : undefined}
      title={[item.round ?? item.job.title, formatDateTime(item.dueAt)]
        .filter(Boolean)
        .join(" · ")}
      className={cn(navRowVariants({ selected }), "flex items-start gap-1.5")}
      onClick={() => nav.open(item)}
    >
      <CalendarDays className="mt-0.5 size-3.5 shrink-0" />
      <span className="line-clamp-2 min-w-0 flex-1">
        {item.round || "Interview"}
      </span>
      <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
        {label}
      </span>
    </button>
  );
}
