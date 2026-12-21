import type { LiveInterviewEntry } from "@nestor/contracts";
import { CalendarDays, ChevronRight } from "lucide-react";
import type { JobNavigation } from "../shell/job-list";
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
import { entryKey } from "./schedule";
function InterviewRow({
  entry,
  nav,
}: {
  entry: LiveInterviewEntry;
  nav: JobNavigation;
}) {
  const { job, round, dueAt, place } = entry;

  return (
    <Item asChild variant="list" size="lg">
      <button type="button" onClick={() => nav.open(entry)}>
        {dueAt ? (
          <time
            dateTime={dueAt}
            className="w-20 shrink-0 text-sm font-medium tabular-nums text-primary"
          >
            {new Date(dueAt).toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        ) : null}
        <ItemContent>
          <ItemTitle className="font-normal">
            <strong className="font-semibold">{job.company}</strong> ·{" "}
            {job.title}
          </ItemTitle>
          {round || place ? (
            <ItemDescription>
              {[round, place].filter(Boolean).join(" · ")}
            </ItemDescription>
          ) : null}
        </ItemContent>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </Item>
  );
}

function RoundGroup({
  title,
  rows,
  nav,
}: {
  title: string;
  rows: LiveInterviewEntry[];
  nav: JobNavigation;
}) {
  return (
    <section className="grid min-w-0 gap-2">
      <h2 className="text-sm font-medium text-foreground-soft">{title}</h2>
      <div className="grid min-w-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel)">
        {rows.map((entry) => (
          <InterviewRow key={entryKey(entry)} entry={entry} nav={nav} />
        ))}
      </div>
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
    const date = new Date(key);
    const label = date.toLocaleDateString(undefined, {
      month: "long",
      day: "numeric",
      weekday: "long",
      year:
        date.getFullYear() === new Date(today).getFullYear()
          ? undefined
          : "numeric",
    });
    return (
      <RoundGroup
        key={key}
        nav={nav}
        title={key === today ? "Today · " + label : label}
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
                ? "No interviews on " + new Date(day).toLocaleDateString()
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
        <RoundGroup nav={nav} title="Awaiting date" rows={waiting} />
      ) : null}
      {past.length ? (
        <details open={!upcoming.length && !waiting.length}>
          <summary className="cursor-pointer text-sm font-medium text-foreground-soft">
            Earlier interviews
          </summary>
          <div className="mt-3 grid gap-4">{past.map(group)}</div>
        </details>
      ) : null}
    </>
  );
}
