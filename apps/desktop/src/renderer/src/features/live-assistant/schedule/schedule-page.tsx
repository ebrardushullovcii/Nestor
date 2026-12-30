import { Link } from "react-router-dom";
import { cva } from "class-variance-authority";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@renderer/components/page-header";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { Agenda } from "./schedule-agenda";
import { InterviewSearch } from "../workspace/job-list";
import type { JobNavigation } from "../workspace/use-call-workspace";
import { LoadingNote } from "../shared/loading-note";
import type { Interviews } from "../workspace/use-interviews";

type OverviewProps = JobNavigation & {
  rail: boolean;
};

export function SchedulePage(props: OverviewProps) {
  const { day, setDay: select } = props.schedule;
  const { schedule } = props;
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto pt-3 pr-2 pb-4 pl-4 scroll-edge-shadow [--scroll-edge-inset:1rem]">
      <div className="mx-auto grid min-w-0 max-w-472 gap-5">
        <PageHeader
          title="Schedule"
          description="Every interview from Job Finder, by day."
        />
        {props.rail ? <InterviewSearch schedule={schedule} /> : null}
        <div className="grid min-w-0 items-start gap-5 min-[54rem]:grid-cols-[minmax(0,1fr)_17rem] min-[72rem]:grid-cols-[minmax(0,1fr)_21rem]">
          <CalendarPanel schedule={schedule} day={day} select={select} />
          <div className="grid min-w-0 gap-4 min-[54rem]:col-start-1 min-[54rem]:row-start-1">
            {day !== null || schedule.query ? (
              <div className="flex gap-2">
                {day !== null ? (
                  <Button size="sm" variant="soft" onClick={() => select(null)}>
                    Show all dates
                  </Button>
                ) : null}
                {schedule.query ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => schedule.setQuery("")}
                  >
                    Clear search
                  </Button>
                ) : null}
              </div>
            ) : null}
            {schedule.status === "error" ? (
              <div role="alert" className="flex items-center gap-2 text-sm">
                Couldn’t load interviews.{" "}
                <Button size="sm" variant="soft" onClick={schedule.refresh}>
                  Retry
                </Button>
              </div>
            ) : schedule.status === "loading" ? (
              <LoadingNote>Loading interviews…</LoadingNote>
            ) : (
              <Agenda nav={props} day={day} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type Props = {
  schedule: Interviews;
  selected: number | null;
  select: (day: number | null) => void;
};

/** Chosen is filled; otherwise today is ringed and a day with interviews tinted. */
const calendarDayVariants = cva(
  "relative grid h-10 place-items-center rounded-(--radius-button) text-sm tabular-nums focus-ring",
  {
    variants: {
      selected: {
        true: "bg-primary-fill text-primary-fill-foreground",
        false: "hover:bg-accent",
      },
      today: { true: "", false: "" },
      booked: { true: "", false: "" },
    },
    compoundVariants: [
      {
        selected: false,
        today: true,
        class: "font-semibold text-primary ring-1 ring-primary ring-inset",
      },
      {
        selected: false,
        booked: true,
        class:
          "bg-(--nav-active-surface) font-semibold text-(--nav-active-foreground)",
      },
    ],
    defaultVariants: { selected: false, today: false, booked: false },
  },
);

function CalendarDay({
  day,
  schedule,
  selected,
  select,
}: Props & { day: number }) {
  const date = new Date(day);
  const count = schedule.days.get(day)?.length ?? 0;
  const current = day === selected;
  const label = date.toLocaleDateString(undefined, { dateStyle: "full" });
  return (
    <button
      type="button"
      aria-pressed={current}
      aria-current={day === schedule.today ? "date" : undefined}
      aria-label={
        label +
        (count
          ? " · " + count + (count === 1 ? " interview" : " interviews")
          : "")
      }
      className={cn(
        calendarDayVariants({
          selected: current,
          today: day === schedule.today,
          booked: count > 0,
        }),
      )}
      onClick={() => select(current ? null : day)}
    >
      {date.getDate()}
      <span className="absolute bottom-1 flex gap-0.5" aria-hidden>
        {Array.from({ length: Math.min(count, 3) }, (_, i) => (
          <span key={i} className="size-1 rounded-full bg-current" />
        ))}
      </span>
    </button>
  );
}

function InterviewCalendar(props: Props) {
  const { schedule, select } = props;
  const [month, setMonth] = useState<Date | null>(null);
  const shown = month ?? new Date(schedule.today);
  const year = shown.getFullYear();
  const index = shown.getMonth();
  const first = new Date(year, index, 1);
  const count = new Date(year, index + 1, 0).getDate();
  const shift = (delta: number) => {
    setMonth(new Date(year, index + delta, 1));
    select(null);
  };
  return (
    <section
      aria-label="Interview calendar"
      className="grid min-w-0 gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-4"
    >
      <div className="flex items-center gap-1">
        <h2 className="mr-auto text-sm font-semibold" aria-live="polite">
          {first.toLocaleDateString(undefined, {
            month: "long",
            year: "numeric",
          })}
        </h2>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            setMonth(null);
            select(schedule.today);
          }}
        >
          Today
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Previous month"
          onClick={() => shift(-1)}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Next month"
          onClick={() => shift(1)}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 7 }, (_, i) => (
          <span
            key={i}
            className="py-1 text-center text-xs text-muted-foreground"
          >
            {new Date(2024, 0, 1 + i).toLocaleDateString(undefined, {
              weekday: "short",
            })}
          </span>
        ))}
        {Array.from({ length: (first.getDay() + 6) % 7 }, (_, i) => (
          <span aria-hidden key={"pad" + i} />
        ))}
        {Array.from({ length: count }, (_, i) => (
          <CalendarDay
            {...props}
            key={i}
            day={new Date(year, index, i + 1).getTime()}
          />
        ))}
      </div>
      <p className="border-t border-(--border-subtle) pt-3 text-xs text-muted-foreground">
        Local time ·{" "}
        {Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ")}
      </p>
    </section>
  );
}

function CalendarPanel({
  schedule,
  day,
  select,
}: {
  schedule: Interviews;
  day: number | null;
  select: (day: number | null) => void;
}) {
  return (
    <aside className="grid gap-3 min-[54rem]:sticky min-[54rem]:top-0 min-[54rem]:col-start-2 min-[54rem]:row-start-1">
      <InterviewCalendar schedule={schedule} selected={day} select={select} />
      <Button asChild variant="soft" size="sm">
        <Link to="/job-finder/applications">
          Manage in Job Finder <ArrowUpRight />
        </Link>
      </Button>
    </aside>
  );
}
