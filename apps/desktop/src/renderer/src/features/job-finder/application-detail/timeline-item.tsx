import { Checkbox } from "@renderer/components/ui/checkbox";
import { useToast } from "@renderer/components/ui/toast";
import { cn } from "@renderer/lib/cn";
import { formatDay } from "./tracker-format";
import type { TimelineItemProps } from "./timeline-item-props";
import { useTrackerChangeToast } from "./tracker-change-toast";
import {
  useTimelineEditDraft,
  useTimelineItemFocus,
  timelineItemCommands,
} from "./use-timeline-item-editor";

import { renderTimelineEditForm } from "./timeline-edit-form";
import { TimelineItemCopy, TimelineItemActions } from "./timeline-item-copy";

export function TimelineItem(props: TimelineItemProps) {
  const { event, onEditingChange } = props;
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const {
    editing,
    setDraft,
    canSave,
    dated,
    schedule,
    trackedRound,
    kind,
    currentEventStatus,
  } = useTimelineEditDraft({ event, props });
  const { close, keepItem, formRef, titleRef, open, editButtonRef } =
    useTimelineItemFocus({ props, editing, setDraft, event, onEditingChange });
  const { save, toggle, remove } = timelineItemCommands({
    event,
    showChange,
    showToast,
    editing,
    canSave,
    dated,
    schedule,
    trackedRound,
    close,
  });
  if (editing) {
    return renderTimelineEditForm({
      keepItem,
      event,
      close,
      save,
      formRef,
      setDraft,
      editing,
      titleRef,
      kind,
      canSave,
    });
  }
  // A tracked round reads its own status, never doneAt: only a cancelled
  // round is struck through, and a settled one is never shown as cancelled.
  const strikeDone = trackedRound
    ? currentEventStatus === "cancelled"
    : event.doneAt !== null;
  return (
    <li
      className={cn(
        "flex items-start gap-3 rounded-(--radius-field) px-2 py-1.5 text-sm",
        event.kind !== "status" && "border border-(--surface-panel-border)",
      )}
      ref={keepItem}
    >
      {dated ? (
        <Checkbox
          aria-label={`${event.title} done`}
          checked={event.doneAt !== null}
          className="translate-y-0.5"
          onCheckedChange={(checked) => void toggle(checked === true)}
        />
      ) : null}
      <TimelineItemCopy
        strikeDone={strikeDone}
        event={event}
        currentEventStatus={currentEventStatus}
        kind={kind}
      />
      <span className="shrink-0 pt-0.5 text-xs text-foreground-muted">
        {event.atPrecision === "unknown" ? "Recorded " : null}
        {formatDay(event.at)}
      </span>
      <TimelineItemActions
        event={event}
        props={props}
        open={open}
        editButtonRef={editButtonRef}
        remove={remove}
      />
    </li>
  );
}
