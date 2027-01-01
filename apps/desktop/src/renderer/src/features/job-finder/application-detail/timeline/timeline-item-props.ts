import { type TrackerEvent } from "@nestor/contracts";

export type TimelineItemProps = {
  event: TrackerEvent;
  editing: boolean;
  onEditingChange: (open: boolean) => void;
  onUpdateStatus?: (() => void) | undefined;
  /** Gone (deleted) while focus was in it. */
  onLeaveWithFocus: () => void;
};
