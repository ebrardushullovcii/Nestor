import { HintTip } from "@renderer/components/ui/tooltip";
import {
  HOME_ACTIVITY_DAYS,
  HOME_RECENT_DAYS,
  type HomeActivityDay,
  type TrackerStatus,
} from "@nestor/contracts";
import { useState } from "react";

import { cn } from "@renderer/lib/cn";
import { formatDate } from "@renderer/lib/format-date";
import { formatHomePercent } from "./home-percent";

// A chart day ("2026-11-02") in the shared date wording, read at local noon
// so no time zone moves it to the day before.
const formatDay = (day: string) => formatDate(new Date(`${day}T12:00:00`));

/**
 * A clean top for the axis: a round step times a power of ten, from the data
 * (at least 1). A floor of 4 drew one sent application as a stub on an
 * empty 0–4 scale, which read as an unfinished chart.
 */
export function niceMax(value: number): number {
  const target = Math.max(1, value);
  const power = 10 ** Math.floor(Math.log10(target));
  // Finer steps than 1-2-5: a peak of 105 topped a 0-200 axis and a peak of
  // 21 a 0-50 one, flattening every bar into the bottom half. These keep the
  // tallest bar above three quarters of the chart height for counts above 10
  // (whole numbers only, since the data is whole counts).
  return (
    [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
      .map((step) => step * power)
      .find((n) => n >= target && Number.isInteger(n)) ?? 10 * power
  );
}

/**
 * Sent per day over the last 28 days, with replies under it on the same
 * days: two single-series column charts sharing one time axis, never two
 * scales on one chart. Hovering or focusing a day shows both numbers.
 *
 * The response rate and pipeline beside it count 30 days. Both windows are
 * named by their length in days, and when the 30-day count is higher the
 * caption says why, so the two numbers never read as a contradiction.
 */
export function ActivityChart(props: {
  days: readonly HomeActivityDay[];
  /** Applications counted by the 30-day response rate and pipeline. */
  sentInRecentWindow?: number;
}) {
  const { days } = props;
  const [hovered, setHovered] = useState<number | null>(null);
  const sentMax = niceMax(Math.max(...days.map((day) => day.sent)));
  const repliesMax = niceMax(Math.max(...days.map((day) => day.replies)));
  const totalSent = days.reduce((sum, day) => sum + day.sent, 0);
  const totalReplies = days.reduce((sum, day) => sum + day.replies, 0);
  const active = hovered === null ? days.at(-1) : days[hovered];
  const windowDays = days.length || HOME_ACTIVITY_DAYS;
  const outsideChart = Math.max(0, (props.sentInRecentWindow ?? 0) - totalSent);

  const step = (by: number) =>
    setHovered((index) =>
      Math.min(days.length - 1, Math.max(0, (index ?? days.length - 1) + by)),
    );

  return (
    <figure
      aria-label="Sent per day. Use the arrow keys to read each day."
      className="grid min-w-0 gap-3 rounded-(--radius-small) outline-none xl:flex-1 xl:grid-rows-[auto_minmax(0,1fr)_auto] focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-ring"
      onBlur={() => setHovered(null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") step(-1);
        else if (event.key === "ArrowRight") step(1);
        else return;
        event.preventDefault();
      }}
      tabIndex={0}
    >
      <figcaption className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <HintTip content="The top bars count applications on the day sent. The lower bars count reply emails on the day received. Use the arrow keys to explore each day.">
          <span
            tabIndex={0}
            className="rounded-(--radius-small) text-sm font-semibold text-(--text-headline) focus-ring"
          >
            Sent per day
          </span>
        </HintTip>
        <span
          className="text-xs text-foreground-soft"
          title="Each reply counts on the day it arrived, whenever its application was sent. One application can get more than one."
        >
          Last {windowDays} days · {totalSent.toLocaleString()} sent ·{" "}
          {totalReplies.toLocaleString()}{" "}
          {totalReplies === 1 ? "reply email" : "reply emails"} logged
        </span>
        {outsideChart > 0 && windowDays < HOME_RECENT_DAYS ? (
          <span
            className="w-full text-xs text-foreground-muted"
            data-window-note
          >
            {outsideChart.toLocaleString()} more{" "}
            {outsideChart === 1 ? "was" : "were"} sent {windowDays + 1}–
            {HOME_RECENT_DAYS} days ago: counted in the {HOME_RECENT_DAYS}-day
            answered share, before this chart starts.
          </span>
        ) : null}
      </figcaption>

      <div aria-hidden className="grid min-w-0 gap-2">
        <Columns
          days={days}
          height="h-16"
          hovered={hovered}
          max={sentMax}
          onHover={setHovered}
          pick={(day) => day.sent}
        />
        <div className="flex items-baseline justify-between text-xs text-foreground-soft">
          <span>Reply emails logged</span>
        </div>
        <Columns
          days={days}
          height="h-8"
          hovered={hovered}
          max={repliesMax}
          onHover={setHovered}
          pick={(day) => day.replies}
        />
        {/* Share the exact mr-8 plot width as Columns (pr-8) so every date
            label sits directly under its plotted daily bar (T1, D3). */}
        <div className="relative mr-8 h-4 text-xs text-foreground-muted">
          {days.map((day, index) =>
            index === days.length - 1 ||
            (index % 7 === 0 && days.length - 1 - index >= 4) ? (
              <span
                className={cn(
                  "absolute top-0 whitespace-nowrap tabular-nums",
                  index === days.length - 1
                    ? "right-0"
                    : index > 0 && "-translate-x-1/2",
                )}
                key={day.day}
                style={
                  index === days.length - 1
                    ? undefined
                    : index === 0
                      ? { left: 0 }
                      : { left: `${((index + 0.5) / days.length) * 100}%` }
                }
              >
                {index === days.length - 1 ? "Today" : formatDay(day.day)}
              </span>
            ) : null,
          )}
        </div>
      </div>

      <p
        aria-live="polite"
        className="min-h-5 text-xs text-foreground-soft tabular-nums"
      >
        {active ? (
          <>
            <span className="font-semibold text-(--text-headline)">
              {active === days.at(-1)
                ? `Today (${formatDay(active.day)})`
                : formatDay(active.day)}
              :
            </span>{" "}
            {active.sent.toLocaleString()} sent ·{" "}
            {active.replies.toLocaleString()}{" "}
            {active.replies === 1 ? "reply" : "replies"}
          </>
        ) : (
          "Point at a day to see its numbers."
        )}
      </p>

      {/* The numbers for a screen reader. In a div: a table ignores the
          1px height of sr-only and kept its 30 rows' height, which added a
          blank screen of scroll under Home. */}
      <div className="sr-only">
        <table>
          <caption>Applications sent and replies per day</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Sent</th>
              <th scope="col">Replies</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.day}>
                <th scope="row">{formatDay(day.day)}</th>
                <td>{day.sent}</td>
                <td>{day.replies}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function Columns(props: {
  days: readonly HomeActivityDay[];
  pick: (day: HomeActivityDay) => number;
  max: number;
  height: string;
  hovered: number | null;
  onHover: (index: number | null) => void;
}) {
  return (
    <div
      className={cn("relative min-w-0", props.height)}
      onPointerLeave={() => props.onHover(null)}
    >
      {/* Hairline grid at the top, the baseline and, where it is a whole
          number, the middle. */}
      {(props.max % 2 === 0 ? [0, 0.5, 1] : [0, 1]).map((at) => (
        <div
          className="absolute inset-x-0 border-t border-(--surface-panel-border)"
          key={at}
          style={{ top: `${at * 100}%` }}
        />
      ))}
      <span className="absolute -top-2 right-0 bg-(--surface-panel) pl-1 text-xs tabular-nums text-foreground-muted">
        {props.max.toLocaleString()}
      </span>
      <div className="absolute inset-0 flex items-end gap-0.5 pr-8">
        {props.days.map((day, index) => {
          const value = props.pick(day);
          return (
            <div
              className="flex h-full min-w-0 flex-1 items-end justify-center"
              key={day.day}
              onPointerEnter={() => props.onHover(index)}
            >
              <div
                className={cn(
                  "w-full max-w-6 rounded-t-xs bg-primary-fill transition-opacity",
                  props.hovered !== null &&
                    props.hovered !== index &&
                    "opacity-55",
                )}
                style={{
                  height:
                    value > 0 ? `max(2px, ${(value / props.max) * 100}%)` : 0,
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Where recently sent applications stand, in pipeline order. */
const STANDING: readonly {
  label: string;
  statuses: readonly TrackerStatus[];
  /** The bar and its legend share one mark per row. */
  breakdown?: (recent: Record<TrackerStatus, number>) => string;
  fill: string;
  /** A quiet fill below 3:1 on the card keeps a visible shape by its edge. */
  edge?: string;
}[] = [
  // Every row counts sends from the last 30 days, so this one is named
  // apart from the all-time Applied counts beside it.
  {
    label: "Applied, no answer yet",
    statuses: ["applied"],
    fill: "var(--chart-waiting)",
  },
  // Still at Heard back: answered, with no assessment, interview or
  // decision yet (an answer that moved on is counted in its later row).
  {
    label: "Heard back, next step open",
    statuses: ["replied"],
    fill: "var(--chart-heard-back)",
  },
  {
    label: "Assessment or interview",
    statuses: ["assessment", "interview"],
    fill: "var(--chart-assessment)",
    breakdown: ({ assessment, interview }) =>
      `${assessment.toLocaleString()} ${assessment === 1 ? "assessment" : "assessments"} · ${interview.toLocaleString()} ${interview === 1 ? "interview" : "interviews"}`,
  },
  { label: "Offer", statuses: ["offer"], fill: "var(--chart-offer)" },
  {
    label: "Rejected",
    statuses: ["rejected"],
    fill: "var(--chart-closed)",
    edge: "var(--chart-closed-edge)",
  },
  {
    label: "Withdrawn or no reply",
    statuses: ["withdrawn", "no_reply"],
    fill: "repeating-linear-gradient(135deg, var(--chart-closed) 0 2px, var(--chart-closed-edge) 2px 3.5px)",
    edge: "var(--chart-closed-edge)",
  },
];

/**
 * One part-to-whole bar: the applications sent in the last 30 days by where
 * each stands now, with a legend that is also the table of counts.
 */
export function StandingBar(props: { recent: Record<TrackerStatus, number> }) {
  const groups = STANDING.map((group) => {
    const count = group.statuses.reduce(
      (sum, status) => sum + props.recent[status],
      0,
    );
    return { ...group, count, hint: group.breakdown?.(props.recent) };
  });
  const total = groups.reduce((sum, group) => sum + group.count, 0);

  return (
    <figure className="grid min-w-0 content-start gap-3">
      <figcaption className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-semibold text-(--text-headline)">
          Application pipeline
        </span>
        <span className="text-xs text-foreground-soft">
          {total.toLocaleString()} sent in the last 30 days
        </span>
      </figcaption>
      {total === 0 ? (
        <p className="text-sm text-foreground-soft">
          No applications recorded as sent in the last 30 days.
        </p>
      ) : (
        <>
          {groups.filter((group) => group.count > 0).length === 1 ? (
            // One stage holds everything: not a solid slab of one colour,
            // but an outlined bar that says so in words.
            <SingleStandingBar
              group={groups.find((group) => group.count > 0) ?? groups[0]!}
              total={total}
            />
          ) : (
            <div aria-hidden className="flex h-3 min-w-0 gap-0.5">
              {groups
                .filter((group) => group.count > 0)
                .map((group, index, shown) => (
                  <HintTip
                    key={group.label}
                    content={
                      group.hint ??
                      `${group.label}: ${group.count.toLocaleString()}`
                    }
                  >
                    <div
                      className={cn(
                        "min-w-1",
                        index === 0 && "rounded-l-xs",
                        index === shown.length - 1 && "rounded-r-xs",
                      )}
                      style={{
                        flexGrow: group.count,
                        background: group.fill,
                        ...(group.edge
                          ? { boxShadow: `inset 0 0 0 1px ${group.edge}` }
                          : {}),
                      }}
                    />
                  </HintTip>
                ))}
            </div>
          )}
          <table className="w-full text-sm">
            <caption className="sr-only">
              Applications sent in the last 30 days by where they stand now
            </caption>
            <tbody>
              {groups.map((group) => (
                <tr
                  className="border-t border-(--surface-panel-border) first:border-t-0"
                  key={group.label}
                >
                  <th
                    className="py-1 text-left font-normal text-(--text-headline)"
                    scope="row"
                  >
                    <HintTip content={group.hint}>
                      <span
                        className="flex items-center gap-2 rounded-(--radius-small) focus-ring"
                        tabIndex={group.hint ? 0 : undefined}
                      >
                        <span
                          aria-hidden
                          className="size-3 shrink-0 rounded-full"
                          style={{
                            background: group.fill,
                            ...(group.edge
                              ? { boxShadow: `inset 0 0 0 1px ${group.edge}` }
                              : {}),
                          }}
                        />
                        {group.label}
                      </span>
                    </HintTip>
                  </th>
                  <td className="py-1 text-right font-semibold tabular-nums text-(--text-headline)">
                    {group.count.toLocaleString()}
                  </td>
                  <td className="w-14 py-1 text-right tabular-nums text-foreground-muted">
                    {formatHomePercent(group.count, total)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}

function SingleStandingBar(props: {
  group: {
    label: string;
    fill: string;
    edge?: string;
    hint: string | undefined;
  };
  total: number;
}) {
  const { group } = props;
  // A hatched mark (withdrawn) uses its edge colour.
  const solid =
    group.fill.includes("gradient(") && group.edge ? group.edge : group.fill;
  return (
    <HintTip content={group.hint}>
      <div
        className="flex h-3 min-w-0 items-center gap-2 rounded-xs px-2 text-xs text-(--text-headline)"
        data-standing-single
        style={{
          background: `color-mix(in srgb, ${solid} 16%, transparent)`,
          boxShadow: `inset 0 0 0 1px ${group.edge ?? solid}`,
        }}
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ background: group.fill }}
        />
        {props.total === 1
          ? `${group.label}: the 1 sent`
          : `${group.label}: all ${props.total.toLocaleString()}`}
      </div>
    </HintTip>
  );
}
