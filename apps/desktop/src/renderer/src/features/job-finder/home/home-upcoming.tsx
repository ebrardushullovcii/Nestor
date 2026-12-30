import type { HomeSummary, HomeUpcoming } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { dayName } from "@renderer/lib/day-names";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import {
  ArrowRight,
  CalendarClock,
  ClipboardList,
  MessagesSquare,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  describeDue,
  describeDueDateOnly,
  describeDueTime,
  isDuePassed,
} from "../application-detail/tracker-format";
import { plural } from "../lists";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/job-finder-route-hrefs";
import { PANEL } from "./home-panel";
import { WarningDot } from "./home-warning-dot";

export function UpcomingHeader({
  interviews = 0,
  awaitingOutcome = 0,
}: {
  interviews?: number;
  awaitingOutcome?: number;
}) {
  return (
    <div className="mb-2 flex items-start gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <h2
          className="inline-flex min-h-6 items-center text-sm font-semibold text-(--text-headline)"
          id="home-upcoming"
        >
          Coming up
        </h2>
        {interviews > 0 ? (
          <Link
            className="inline-flex min-h-6 items-center rounded-(--radius-small) text-(length:--text-small) tabular-nums text-foreground-soft hover:underline focus-ring"
            to={JOB_FINDER_ROUTE_PATHS.schedule}
          >
            {plural(interviews, "interview")} this week
          </Link>
        ) : null}
        {awaitingOutcome > 0 ? (
          <Link
            className="inline-flex min-h-6 items-center rounded-(--radius-small) text-(length:--text-small) tabular-nums text-foreground-soft hover:text-foreground hover:underline focus-ring"
            to={JOB_FINDER_ROUTE_PATHS.schedule}
          >
            {awaitingOutcome.toLocaleString()} awaiting outcome
          </Link>
        ) : null}
      </div>
      <Button asChild className="ml-auto" size="xs" variant="ghost">
        <Link to={JOB_FINDER_ROUTE_PATHS.schedule}>
          View schedule
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </div>
  );
}

const UPCOMING_ICONS = {
  interview: MessagesSquare,
  assessment: ClipboardList,
  reminder: CalendarClock,
};

function dateOnlyDue(item: HomeUpcoming, now: number) {
  return item.dueAtPrecision === "day"
    ? describeDueDateOnly(item.at, now, { kind: item.kind })
    : null;
}

function UpcomingItem(props: {
  item: HomeUpcoming;
  now: number;
  onOpen: () => void;
}) {
  const { item, now } = props;
  const at = new Date(item.at);
  const due = { kind: item.kind };
  const day = dateOnlyDue(item, now);
  const when =
    day?.label ??
    (at.getTime() <= now
      ? describeDue(item.at, now, due)
      : dayName(at, new Date(now)));
  const passed = day?.overdue ?? isDuePassed(item.at, now, due);
  // An interview that already happened awaits its outcome, calmly, as
  // Schedule shows it; only a passed deadline or reminder carries the dot.
  const overdue = passed && item.kind !== "interview";
  const Icon = UPCOMING_ICONS[item.kind];
  return (
    <li className="min-w-0 border-t border-(--surface-panel-border) first:border-t-0">
      <button
        className="flex w-full min-w-0 items-start gap-3 rounded-(--radius-small) px-1 py-2 text-left outline-none hover:bg-secondary/40 focus-ring"
        onClick={props.onOpen}
        type="button"
      >
        <Icon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-foreground-soft"
        />
        <span className="grid min-w-0 flex-1">
          <span
            className="line-clamp-2 wrap-anywhere text-(length:--text-item) font-medium text-(--text-headline)"
            title={item.what}
          >
            {item.what}
          </span>
          <span
            className="truncate text-(length:--text-small) text-foreground-soft"
            title={`${item.company} · ${item.title}`}
          >
            {item.company} · {item.title}
          </span>
        </span>
        <time
          className="grid shrink-0 justify-items-end text-(length:--text-small) tabular-nums"
          data-upcoming-when
          dateTime={day?.date ?? item.at}
          title={day ? formatDate(at) : formatDateTime(at)}
        >
          <span
            className={cn(
              overdue
                ? "inline-flex items-center gap-1.5 font-semibold text-foreground"
                : "font-medium text-(--text-headline)",
            )}
          >
            {overdue ? <WarningDot /> : null}
            {when}
          </span>
          {!day ? (
            <span className="text-foreground-soft">
              {describeDueTime(item.at, now, due)}
            </span>
          ) : null}
        </time>
      </button>
    </li>
  );
}

export function HomeUpcomingPanel({
  summary,
  navigate,
}: {
  summary: HomeSummary;
  navigate: (to: string) => void;
}) {
  const now = Date.now();
  const awaitingOutcome = summary.upcoming.filter(
    (item) =>
      item.kind === "interview" &&
      (dateOnlyDue(item, now)?.overdue ??
        isDuePassed(item.at, now, { kind: item.kind })),
  ).length;
  return (
    <section aria-labelledby="home-upcoming" className={PANEL}>
      <UpcomingHeader
        awaitingOutcome={awaitingOutcome}
        interviews={summary.interviewsThisWeek}
      />
      {summary.upcoming.length === 0 ? (
        <div className="grid gap-1 py-2">
          <p className="text-sm text-foreground-soft">
            No interviews, assessments or reminders in the next 7 days.
          </p>
          {(summary.undatedScheduleCount ?? 0) > 0 ? (
            <p
              className="flex min-w-0 items-baseline gap-2 text-sm text-foreground"
              data-home-undated-schedule
            >
              <span className="min-w-0">
                {`${(summary.undatedScheduleCount ?? 0).toLocaleString()} active ${
                  summary.undatedScheduleCount === 1
                    ? "role needs"
                    : "roles need"
                } a date`}
              </span>
              <Link
                className="inline-flex min-h-6 shrink-0 items-center rounded-(--radius-small) text-(length:--text-small) font-medium text-primary hover:underline focus-ring"
                to={JOB_FINDER_ROUTE_PATHS.schedule}
              >
                Set dates
              </Link>
            </p>
          ) : null}
        </div>
      ) : (
        <ul className="grid min-w-0">
          {summary.upcoming.map((item) => (
            <UpcomingItem
              item={item}
              key={`${item.jobId}:${item.at}:${item.what}`}
              now={now}
              onOpen={() =>
                navigate(
                  `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${item.jobId}`,
                )
              }
            />
          ))}
        </ul>
      )}
      {(summary.upcomingTotal ?? 0) > summary.upcoming.length ? (
        <Button
          className="mt-1"
          onClick={() => navigate(JOB_FINDER_ROUTE_PATHS.schedule)}
          size="compact"
          variant="ghost"
        >
          {`${((summary.upcomingTotal ?? 0) - summary.upcoming.length).toLocaleString()} more coming up`}
          <ArrowRight aria-hidden />
        </Button>
      ) : null}
    </section>
  );
}
