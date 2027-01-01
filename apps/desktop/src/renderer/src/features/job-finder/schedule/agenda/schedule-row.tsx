import {
  CLOSED_TRACKER_STATUSES,
  type ScheduleEventItem,
} from "@nestor/contracts";
import { ScheduleRowFrame } from "@renderer/components/schedule-row";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ArrowUpRight } from "lucide-react";
import { memo, type MouseEvent } from "react";
import type { ScheduleKind } from "../../application-detail/timeline/schedule-model";
import {
  isBehind,
  isScheduleKind,
  isWebUrl,
  KIND_DOT_CLASS,
  KIND_LABEL,
  rowCue,
  timeCell,
} from "../../application-detail/timeline/schedule-model";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { PrepareInterviewButton } from "../prepare-interview-button";
import { ScheduleRowMenu } from "./schedule-row-menu";

import type { ScheduleRowActions } from "./schedule-row-actions";
export type { ScheduleRowActions } from "./schedule-row-actions";

/** Opens a meeting or submission link only when it is a web address. */
function openScheduleLink(place: string | null): void {
  if (isWebUrl(place)) openUrlInJobFinderBrowser(place.trim());
}

/**
 * One entry: a fixed time column, the kind's dot, `Company · Event` over the
 * role and at most one quiet cue, at most one quiet action, and `⋯`. A click
 * anywhere but a control opens the application.
 */
export const ScheduleRow = memo(function ScheduleRow(
  props: ScheduleRowActions & {
    item: ScheduleEventItem;
    context: "day" | "section";
    now: Date;
    /** The one meeting starting within the hour (accented, filled Join). */
    imminent: boolean;
    /** Interview already held, still open: Add outcome. */
    awaiting: boolean;
    selected: boolean;
  },
) {
  const { item, now } = props;
  const event = item.event;
  const kind = isScheduleKind(event.kind) ? event.kind : "reminder";
  const time = timeCell(event, now, props.context);
  const cue = rowCue(item, now, props.imminent);
  const done = event.doneAt !== null;
  // A meeting that already ended is never joined: whatever section it is
  // shown in, an open interview past its hour asks for its outcome.
  const awaitingOutcome =
    props.awaiting || (!done && kind === "interview" && isBehind(event, now));
  const line1 = scheduleRowTitle(item);
  const line2 = cue ? `${item.title} · ${cue.text}` : item.title;
  const link = isWebUrl(event.place) ? event.place : null;
  // Nothing left to prepare once the interview has happened.
  const prepare = awaitingOutcome ? null : schedulePrepareAction(item, line1);

  const action = scheduleRowAction(props, {
    done,
    awaitingOutcome,
    kind,
    line1,
    link,
  });
  const onRowClick = (clickEvent: MouseEvent<HTMLLIElement>) => {
    const target = clickEvent.target;
    // Controls (and the portalled menu, whose events bubble here) act alone.
    if (
      target instanceof Element &&
      target.closest("button, a, input, [role='menu']")
    )
      return;
    props.onOpen(item);
  };

  return (
    // The row's own button carries keyboard access; the wider click target
    // only repeats it for the pointer.
    <ScheduleRowFrame
      className={cn(
        "flex-nowrap cursor-pointer hover:bg-accent/70",
        props.selected && "bg-(--accent-tint) hover:bg-(--accent-tint)",
      )}
    >
      <li
        data-schedule-event-id={event.id}
        data-schedule-kind={kind}
        data-schedule-row
        data-schedule-row-done={done || undefined}
        data-selected={props.selected || undefined}
        onClick={onRowClick}
      >
        <span className="grid w-20 shrink-0 tabular-nums @xl:w-28" data-schedule-time>
          <span
            className={cn(
              "text-(length:--text-small) leading-5",
              kind === "interview"
                ? "font-medium text-foreground"
                : "text-foreground-soft",
            )}
            title={
              time.secondary
                ? `${time.primary} ${time.secondary}`
                : time.primary
            }
          >
            {time.primary}
          </span>
          {time.secondary ? (
            <span className="truncate text-xs leading-4 text-foreground-soft">
              {time.secondary}
            </span>
          ) : null}
        </span>
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", KIND_DOT_CLASS[kind])}
        />
        <div className="grid min-w-0 flex-1">
          <button
            aria-label={`${KIND_LABEL[kind]}: ${line1}. ${line2}. Open the application`}
            className="flex min-h-6 min-w-0 w-full items-center rounded-(--radius-small) text-left outline-none focus-ring"
            data-schedule-row-open
            onClick={() => props.onOpen(item)}
            type="button"
          >
            <span
              className={cn(
                "line-clamp-3 text-sm leading-5 @xl:line-clamp-2 font-medium break-words",
                done ? "text-foreground-soft" : "text-foreground",
              )}
              title={line1}
            >
              {line1}
            </span>
          </button>
          <span
            className="truncate text-(length:--text-small) leading-5 text-foreground-soft"
            title={line2}
          >
            {item.title}
            {cue ? (
              <>
                {" · "}
                <span
                  className={cn(
                    cue.kind === "imminent" && "font-medium text-primary",
                  )}
                  data-schedule-cue={cue.kind}
                >
                  {cue.text}
                </span>
              </>
            ) : null}
          </span>
        </div>

        {prepare || action ? (
          <div className="flex shrink-0 items-center gap-1">
            {prepare}
            {action}
          </div>
        ) : null}
        <ScheduleRowMenu {...props} done={done} label={line1} />
      </li>
    </ScheduleRowFrame>
  );
});

function schedulePrepareAction(item: ScheduleEventItem, label: string) {
  const { company, event, jobId, status, title } = item;
  if (
    event.kind !== "interview" ||
    event.doneAt !== null ||
    CLOSED_TRACKER_STATUSES.includes(status)
  )
    return null;
  return (
    <PrepareInterviewButton
      entry={{ job: { id: jobId, company, title }, eventId: event.id }}
      label={label}
    />
  );
}

function scheduleRowAction(
  props: Parameters<typeof ScheduleRow>[0],
  row: {
    done: boolean;
    awaitingOutcome: boolean;
    kind: ScheduleKind;
    line1: string;
    link: string | null;
  },
) {
  const { item } = props;
  const { done, awaitingOutcome, kind, line1, link } = row;
  return done ? null : awaitingOutcome ? (
    <Button
      onClick={() => props.onUpdateStatus(item)}
      size="sm"
      type="button"
      variant="ghost"
    >
      Add outcome
    </Button>
  ) : link && kind === "interview" ? (
    <Button
      aria-label={`Join ${line1} (opens the meeting link)`}
      onClick={() => openScheduleLink(link)}
      size="sm"
      title={link}
      type="button"
      variant={props.imminent ? "primary" : "ghost"}
    >
      Join
      <ArrowUpRight aria-hidden />
    </Button>
  ) : link ? (
    <Button
      aria-label={`Open ${line1} (opens the link)`}
      onClick={() => openScheduleLink(link)}
      size="sm"
      title={link}
      type="button"
      variant="ghost"
    >
      Open
      <ArrowUpRight aria-hidden />
    </Button>
  ) : kind !== "interview" ? (
    <Button
      aria-label={`Mark ${line1} done`}
      onClick={() => props.onToggleDone(item, true)}
      size="sm"
      type="button"
      variant="ghost"
    >
      Mark done
    </Button>
  ) : null;
}

function scheduleRowTitle(item: ScheduleEventItem) {
  const { event } = item;
  const trimmedCompany = item.company.trim();
  const trimmedTitle = event.title.trim();
  const titleRepeatsCompany =
    trimmedCompany.length > 0 &&
    trimmedTitle.toLowerCase().startsWith(trimmedCompany.toLowerCase()) &&
    (trimmedTitle.length === trimmedCompany.length ||
      /^[\s:—–\-,·.]/u.test(trimmedTitle.slice(trimmedCompany.length)));
  return titleRepeatsCompany
    ? trimmedTitle
    : `${item.company} · ${event.title}`;
}
