import type { ScheduleEventItem } from "@nestor/contracts";
import { isTrackedRoundKind } from "../../application-detail/timeline/event-outcome";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import type { ScheduleRowActions } from "./schedule-row-actions";

export function ScheduleRowMenu(
  props: ScheduleRowActions & {
    item: ScheduleEventItem;
    done: boolean;
    label: string;
  },
) {
  const { item, done } = props;
  const markLabel = done
    ? "Mark open"
    : item.event.kind === "assessment"
      ? "Mark submitted"
      : item.event.kind === "interview"
        ? "Mark completed"
        : "Mark done";
  const actions: MenuAction[] = [
    ...(isTrackedRoundKind(item.event.kind)
      ? [
          {
            label: "Update status & notes…",
            onSelect: () => props.onUpdateStatus(item),
          },
        ]
      : []),
    {
      label: markLabel,
      onSelect: () => props.onToggleDone(item, !done),
      restoreFocus: true,
    },
    { label: "Reschedule…", onSelect: () => props.onReschedule(item) },
    {
      label: "Add to calendar (.ics)",
      onSelect: () => props.onDownloadIcs(item),
      restoreFocus: true,
    },
    { label: "Edit…", onSelect: () => props.onEdit(item) },
    { label: "Open application", onSelect: () => props.onOpen(item) },
    {
      label: "Delete",
      onSelect: () => props.onDelete(item),
      destructive: true,
    },
  ];
  return (
    <ActionMenu
      label={`More for ${props.label}`}
      menuLabel={`Actions for ${props.label}`}
      width={224}
      actions={actions}
      data={{ "data-schedule-row-menu": "" }}
    />
  );
}
