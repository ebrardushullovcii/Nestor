import type { ScheduleEventItem } from "@nestor/contracts";

export interface ScheduleRowActions {
  onOpen: (item: ScheduleEventItem) => void;
  onToggleDone: (item: ScheduleEventItem, done: boolean) => void;
  onUpdateStatus: (item: ScheduleEventItem) => void;
  onReschedule: (item: ScheduleEventItem) => void;
  onEdit: (item: ScheduleEventItem) => void;
  onDelete: (item: ScheduleEventItem) => void;
  onDownloadIcs: (item: ScheduleEventItem) => void;
}
