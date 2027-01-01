import { isTrackedRoundKind, EventStatusBadge } from "./event-outcome";
import type { RefObject } from "react";
import { type TrackerEvent, type TrackerEventStatus } from "@nestor/contracts";
import { ClipboardList, Pencil, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { shortDayTime } from "../tracking/schedule-model";
import { formatEventDue } from "../tracking/tracker-format";

import { ADD_LABEL } from "./application-event-draft";
import type { TimelineItemProps } from "./timeline-item-props";

export function TimelineItemCopy({
  strikeDone,
  event,
  currentEventStatus,
  kind,
}: {
  strikeDone: boolean;
  event: TrackerEvent;
  currentEventStatus: TrackerEventStatus | null;
  kind: TrackerEvent["kind"];
}) {
  return (
    <div className="min-w-0 flex-1">
      <p className={cn(strikeDone && "text-foreground-muted line-through")}>
        {event.kind === "status" ? (
          <span className="text-foreground-soft">
            Moved to {event.title}
            {event.source === "mailbox" || event.source === "board" ? (
              <span
                className="ml-1.5 text-xs text-foreground-muted"
                data-event-source={event.source}
              >
                · from {event.source === "board" ? "job board" : "mailbox"}
              </span>
            ) : null}
          </span>
        ) : (
          <>
            {event.kind === "assessment" ? (
              <ClipboardList
                aria-hidden
                className="mr-1 inline size-4 text-foreground-soft"
              />
            ) : null}
            <span className="font-semibold">{ADD_LABEL[event.kind]}</span>{" "}
            {event.title}
            {isTrackedRoundKind(kind) && currentEventStatus ? (
              <EventStatusBadge kind={kind} status={currentEventStatus} />
            ) : null}
            {event.source === "mailbox" || event.source === "board" ? (
              <span
                className="ml-2 inline-flex items-center rounded-full border border-(--surface-panel-border) px-1.5 py-0.5 align-middle text-xs font-normal text-foreground-muted no-underline"
                data-event-source={event.source}
              >
                {event.source === "board" ? "From job board" : "From mailbox"}
                {event.editedAt ? " · edited" : ""}
              </span>
            ) : null}
          </>
        )}
      </p>
      {event.dueAt ? (
        <p className="wrap-anywhere text-(length:--text-small) tabular-nums text-foreground-soft">
          {formatEventDue(event)}
          {event.place ? ` · ${event.place}` : ""}
        </p>
      ) : null}
      {event.kind === "interview" && event.previousDueAt ? (
        <p className="text-(length:--text-small) tabular-nums text-foreground-muted">
          Moved from {shortDayTime(event.previousDueAt, new Date())}
        </p>
      ) : null}
      {event.body ? (
        <p className="whitespace-pre-wrap text-foreground-soft">{event.body}</p>
      ) : null}
    </div>
  );
}

export function TimelineItemActions({
  event,
  props,
  open,
  editButtonRef,
  remove,
}: {
  event: TrackerEvent;
  props: TimelineItemProps;
  open: () => void;
  editButtonRef: RefObject<HTMLButtonElement | null>;
  remove: () => undefined;
}) {
  return event.kind !== "status" ? (
    // 32px targets with room between them, on the app's focus ring.
    <span
      className="-my-1 -mr-1 flex shrink-0 items-center gap-1"
      data-timeline-actions
    >
      {props.onUpdateStatus ? (
        <Button
          onClick={props.onUpdateStatus}
          size="toolbar"
          title="Update status and optional notes"
          type="button"
          variant="ghost"
        >
          Status
        </Button>
      ) : null}
      <Button
        aria-label={`Edit ${event.title}`}
        onClick={open}
        ref={editButtonRef}
        size="icon-sm"
        title="Edit"
        type="button"
        variant="ghost"
      >
        <Pencil aria-hidden />
      </Button>
      <Button
        aria-label={`Delete ${event.title}`}
        onClick={remove}
        size="icon-sm"
        title="Delete (Undo in the notice)"
        type="button"
        variant="ghost"
      >
        <Trash2 aria-hidden />
      </Button>
    </span>
  ) : null;
}
