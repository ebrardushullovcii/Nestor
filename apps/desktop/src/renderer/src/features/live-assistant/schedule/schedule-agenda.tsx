import { LiveMeetingPlace, type LiveInterviewEntry } from "@nestor/contracts";
import { CalendarDays, ChevronRight } from "lucide-react";
import type { JobNavigation } from "../workspace/use-call-workspace";
import { EARLIER } from "../workspace/past-calls";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@renderer/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@renderer/components/ui/item";
import { cn } from "@renderer/lib/utils";
import { formatDate, formatTime } from "@renderer/lib/format-date";
import { CallTitle, LIST_ROW } from "./call-title";
import { entryKey, isPastToday } from "./round-entries";

const NEAR_DAYS: Record<number, string> = {
  [-1]: "Yesterday",
  0: "Today",
  1: "Tomorrow",
};

/**
 * Worded as Job Finder's Schedule names its days: "Today" with "Mon Dec 21"
 * muted beside it, otherwise "Thursday" with "Dec 24" ("Jan 8, 2027" outside
 * this year). Both keys are local start-of-day timestamps.
 */
function dayHeading(key: number, today: number) {
  const date = new Date(key);
  const detail = formatDate(date, new Date(today));
  const near = NEAR_DAYS[Math.round((key - today) / 86_400_000)];
  if (near) {
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    return { label: near, detail: `${weekday} ${detail}` };
  }
  const weekday = date.toLocaleDateString(undefined, { weekday: "long" });
  return { label: weekday, detail };
}
function InterviewRow({
  entry,
  nav,
  dated,
}: {
  entry: LiveInterviewEntry;
  nav: JobNavigation;
  dated: boolean;
}) {
  const { job, round, dueAt, done } = entry;
  const place = LiveMeetingPlace(entry.place)?.label;
  const state = done ? "Done" : isPastToday(entry, nav.schedule.now) && "Past";
  // Each dot stays with what follows it, so none is left over where the line is cut.
  const detail = [state, round, place].filter(Boolean).join(" ·\u00a0");

  return (
    // Job Finder's Schedule row: its inset, height, divider and time face.
    <Item asChild variant="list" className={LIST_ROW}>
      <button
        type="button"
        onClick={() => (done ? nav.pastCalls(job) : nav.open(entry))}
      >
        {dueAt ? (
          <time
            dateTime={dueAt}
            className={cn(
              "shrink-0 text-(length:--text-small) leading-5 font-medium tabular-nums text-foreground",
              dated ? "w-24" : "w-18",
            )}
          >
            {dated ? (
              <span className="block text-foreground-soft">
                {formatDate(dueAt)}
              </span>
            ) : null}
            {formatTime(dueAt)}
          </time>
        ) : dated ? (
          <span className="w-24 shrink-0 text-(length:--text-small) leading-5 text-foreground-soft">
            No date yet
          </span>
        ) : null}
        <ItemContent>
          <ItemTitle
            title={job.company + " · " + job.title}
            className="line-clamp-2 font-normal whitespace-normal [overflow-wrap:anywhere]"
          >
            <CallTitle strong company={job.company} title={job.title} />
          </ItemTitle>
          {detail ? (
            <ItemDescription
              title={detail}
              className="line-clamp-2 [overflow-wrap:anywhere]"
            >
              {detail}
            </ItemDescription>
          ) : null}
        </ItemContent>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </Item>
  );
}

/** `dated` rows stand outside a day heading, so each says its own day. */
export function InterviewList(props: {
  rows: LiveInterviewEntry[];
  nav: JobNavigation;
  dated?: boolean;
}) {
  return (
    <div className="surface-panel-shell grid min-w-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)">
      {props.rows.map((entry) => (
        <InterviewRow
          key={entryKey(entry)}
          entry={entry}
          nav={props.nav}
          dated={!!props.dated}
        />
      ))}
    </div>
  );
}

function RoundGroup({
  title,
  detail,
  rows,
  nav,
}: {
  title: string;
  detail?: string;
  rows: LiveInterviewEntry[];
  nav: JobNavigation;
}) {
  return (
    <section className="grid min-w-0 gap-2">
      {/* Job Finder's Schedule day heading: a name, then the date muted. */}
      <h2 className="flex items-baseline gap-2 text-sm leading-5 font-semibold text-foreground">
        {title}
        {detail ? (
          <span className="text-(length:--text-small) leading-5 font-normal text-foreground-soft tabular-nums">
            {detail}
          </span>
        ) : null}
      </h2>
      <InterviewList rows={rows} nav={nav} />
    </section>
  );
}

export function Agenda({
  nav,
  day,
}: {
  nav: JobNavigation;
  day: number | null;
}) {
  const { days, upcoming, past, waiting, today, query } = nav.schedule;
  const group = (key: number) => {
    const heading = dayHeading(key, today);
    return (
      <RoundGroup
        key={key}
        nav={nav}
        title={heading.label}
        detail={heading.detail}
        rows={days.get(key) ?? []}
      />
    );
  };
  if (day !== null && days.has(day)) return group(day);
  if (day !== null || !nav.schedule.jobs.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>
            <CalendarDays className="size-6 text-primary" />
          </EmptyMedia>
          <EmptyTitle>
            <h2>
              {day !== null
                ? "No interviews on " + formatDate(day)
                : query
                  ? "No matching interviews"
                  : "No interviews yet"}
            </h2>
          </EmptyTitle>
          <EmptyDescription>
            {query
              ? "Try a different company, role or round."
              : "Set an application to Interview or schedule a round in Job Finder."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      {upcoming.map(group)}
      {waiting.length ? (
        <RoundGroup nav={nav} title="No date yet" rows={waiting} />
      ) : null}
      {past.length ? (
        <details open={!upcoming.length && !waiting.length}>
          <summary className="cursor-pointer text-sm leading-5 font-semibold text-foreground-soft">
            {EARLIER}
          </summary>
          <div className="mt-3 grid gap-4">{past.map(group)}</div>
        </details>
      ) : null}
    </>
  );
}
