import { useTrackerChangeToast } from "../../application-detail/application-detail";
import {
  EventOutcomeDialog,
  isTrackedRoundKind,
} from "../../application-detail/timeline/event-outcome";
import type { ScheduleDialogRequest } from "./schedule-dialog-request";
import { EventFormDialog } from "./schedule-event-form";
import { RescheduleDialog } from "./schedule-reschedule-dialog";

/**
 * `+ Add`, `Set date` and `Edit` share one form; `Reschedule` has its own
 * quick moves. Every save goes through the tracker's commands and offers Undo.
 */
export function ScheduleEventDialog(props: {
  request: ScheduleDialogRequest;
  open: boolean;
  onClose: () => void;
  now: Date;
}) {
  const showChange = useTrackerChangeToast();
  if (props.request.mode === "reschedule")
    return (
      <RescheduleDialog
        item={props.request.item}
        now={props.now}
        onClose={props.onClose}
        open={props.open}
      />
    );
  if (props.request.mode === "outcome") {
    const { item } = props.request;
    const roundKind = isTrackedRoundKind(item.event.kind)
      ? item.event.kind
      : "interview";
    return (
      <EventOutcomeDialog
        onClose={props.onClose}
        onSaved={(summary, result) =>
          showChange(summary, result, `${item.company} · ${item.event.title}`)
        }
        open={props.open}
        target={{
          jobId: item.jobId,
          company: item.company,
          jobTitle: item.title,
          applicationStatus: item.status,
          kind: roundKind,
          event: item.event,
        }}
      />
    );
  }
  return (
    <EventFormDialog
      now={props.now}
      onClose={props.onClose}
      open={props.open}
      request={props.request}
    />
  );
}

export type { ScheduleDialogRequest } from "./schedule-dialog-request";
