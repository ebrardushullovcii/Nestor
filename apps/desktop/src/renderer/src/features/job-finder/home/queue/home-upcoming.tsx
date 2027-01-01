import type { HomeSummary, HomeUpcoming } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { dayName } from "@renderer/lib/day-names";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import {
  describeDue,
  describeDueDateOnly,
  describeDueTime,
  isDuePassed,
} from "../../application-detail/timeline/tracker-format";
import { plural } from "../../lists";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { PANEL, PANEL_SUBTITLE, PANEL_TITLE } from "../home-panel";
import { WarningDot } from "../home-warning-dot";

export function UpcomingHeader({ interviews = 0 }: { interviews?: number }) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className={PANEL_TITLE} id="home-upcoming">
          Coming up
        </h2>
        <Link
          className="-my-1 inline-flex min-h-6 items-center rounded-(--radius-small) text-(length:--text-small) font-medium text-(--link) hover:underline focus-ring"
          to={JOB_FINDER_ROUTE_PATHS.schedule}
        >
          Schedule
        </Link>
      </div>
      {interviews > 0 ? (
        <p className={cn(PANEL_SUBTITLE, "mt-1")}>
          {plural(interviews, "interview")} this week
        </p>
      ) : null}
    </>
  );
}

function dateOnlyDue(item: HomeUpcoming, now: number) {
  return item.dueAtPrecision === "day"
    ? describeDueDateOnly(item.at, now, { kind: item.kind })
    : null;
}

/** An interview that already happened and waits for its outcome. */
function awaitsOutcome(item: HomeUpcoming, now: number) {
  return (
    item.kind === "interview" &&
    (dateOnlyDue(item, now)?.overdue ??
      isDuePassed(item.at, now, { kind: item.kind }))
  );
}

const ROW =
  "min-w-0 border-t border-(--surface-panel-border) py-3 first:border-t-0";
const ROW_BUTTON =
  "-mx-2 flex min-w-0 items-start gap-3 rounded-(--radius-small) px-2 text-left outline-none hover:bg-secondary/40 focus-ring";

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
  const overdue = day?.overdue ?? isDuePassed(item.at, now, due);
  return (
    <li className={ROW}>
      <button
        className={cn(ROW_BUTTON, "w-[calc(100%+1rem)]")}
        onClick={props.onOpen}
        type="button"
      >
        <span className="grid min-w-0 flex-1">
          <span
            className="line-clamp-2 wrap-anywhere text-(length:--text-item) font-medium text-(--text-headline)"
            title={item.what}
          >
            {item.what}
          </span>
          <span
            className="truncate text-(length:--text-small) leading-5 text-foreground-soft"
            title={`${item.company} · ${item.title}`}
          >
            {item.company} · {item.title}
          </span>
        </span>
        <time
          className="grid shrink-0 justify-items-end text-(length:--text-small) leading-5 tabular-nums"
          data-upcoming-when
          dateTime={day?.date ?? item.at}
          title={day ? formatDate(at) : formatDateTime(at)}
        >
          <span
            className={cn(
              "text-(--text-headline)",
              when === "Today" && "font-semibold",
              // Only a passed deadline or reminder carries the dot.
              overdue && "inline-flex items-center gap-1.5 font-semibold",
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

/** A held interview asks one calm question instead of showing a passed time. */
function OutcomeItem(props: {
  item: HomeUpcoming;
  now: number;
  to: string;
  onAddOutcome: () => void;
}) {
  const { item, now } = props;
  const at = new Date(item.at);
  const day = dayName(at, new Date(now));
  const about = `${item.what} · ${item.company}`;
  return (
    <li className={cn(ROW, "flex items-center justify-between gap-3")}>
      <Link className={cn(ROW_BUTTON, "flex-1")} to={props.to}>
        <span className="grid min-w-0 flex-1">
          <span className="text-(length:--text-item) font-medium text-(--text-headline)">
            How did it go?
          </span>
          <span
            className="line-clamp-2 wrap-anywhere text-(length:--text-small) leading-5 text-foreground-soft"
            title={`${about} · ${item.title}`}
          >
            {about},{" "}
            <time data-upcoming-when dateTime={item.at}>
              {day === "Today" || day === "Yesterday" ? day.toLowerCase() : day}
            </time>
          </span>
        </span>
      </Link>
      <Button
        aria-label={`Add outcome for ${about}`}
        className="shrink-0"
        onClick={props.onAddOutcome}
        size="compact"
        variant="soft"
      >
        Add outcome
      </Button>
    </li>
  );
}

export function HomeUpcomingPanel({
  summary,
  navigate,
}: {
  summary: HomeSummary;
  navigate: (to: string, state?: unknown) => void;
}) {
  const now = Date.now();
  const later = (summary.upcomingTotal ?? 0) - summary.upcoming.length;
  return (
    <section
      aria-labelledby="home-upcoming"
      className={cn(PANEL, "flex flex-1 flex-col")}
    >
      <UpcomingHeader interviews={summary.interviewsThisWeek} />
      {summary.upcoming.length === 0 ? (
        <NothingUpcoming undated={summary.undatedScheduleCount ?? 0} />
      ) : (
        <ul className="mt-3 grid min-w-0">
          {summary.upcoming.map((item) => {
            const to = `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${item.jobId}`;
            const key = `${item.jobId}:${item.at}:${item.what}`;
            return awaitsOutcome(item, now) ? (
              <OutcomeItem
                item={item}
                now={now}
                to={to}
                key={key}
                onAddOutcome={() =>
                  navigate(JOB_FINDER_ROUTE_PATHS.schedule, {
                    addOutcome: {
                      jobId: item.jobId,
                      at: item.at,
                      what: item.what,
                    },
                  })
                }
              />
            ) : (
              <UpcomingItem
                item={item}
                now={now}
                onOpen={() => navigate(to)}
                key={key}
              />
            );
          })}
        </ul>
      )}
      {later > 0 ? (
        <div className="border-t border-(--surface-panel-border) pt-2">
          <Button
            className="-ml-2 px-2 has-[>svg]:px-2"
            onClick={() => navigate(JOB_FINDER_ROUTE_PATHS.schedule)}
            size="compact"
            variant="ghost"
          >
            <ChevronRight aria-hidden />
            {`${later.toLocaleString()} more later`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function NothingUpcoming({ undated }: { undated: number }) {
  return (
    <div className="mt-1 grid gap-1">
      <p className={PANEL_SUBTITLE}>
        No interviews, assessments or reminders in the next 7 days.
      </p>
      {undated > 0 ? (
        <p
          className="flex min-w-0 items-baseline gap-2 text-(length:--text-small) text-foreground"
          data-home-undated-schedule
        >
          <span className="min-w-0">
            {`${undated.toLocaleString()} active ${
              undated === 1 ? "role needs" : "roles need"
            } a date`}
          </span>
          <Link
            className="inline-flex min-h-6 shrink-0 items-center rounded-(--radius-small) font-medium text-(--link) hover:underline focus-ring"
            to={JOB_FINDER_ROUTE_PATHS.schedule}
          >
            Set dates
          </Link>
        </p>
      ) : null}
    </div>
  );
}
