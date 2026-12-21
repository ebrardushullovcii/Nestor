import type { ScheduleEventItem } from "@nestor/contracts";
import { useMemo, useRef } from "react";

import { useToast } from "@renderer/components/ui/toast";
import { useTrackerChangeToast } from "@renderer/features/applications/application-detail";
import { describeError } from "@renderer/features/applications/use-application";

import type { ScheduleDialogRequest } from "./schedule-event-dialog";
import { downloadScheduleIcs } from "./schedule-ics";
import type { ScheduleRowActions } from "./schedule-row";

/**
 * A row's actions, stable across renders (rows are memoized): Mark done or
 * open and Delete run the tracker's commands and offer Undo; Reschedule and
 * Edit open their dialog; `.ics` saves a calendar file.
 */
export function useScheduleRowActions(input: {
  onOpen: (item: ScheduleEventItem) => void;
  openDialog: (request: ScheduleDialogRequest) => void;
}): ScheduleRowActions {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const latest = useRef({ showChange, showToast, ...input });
  latest.current = { showChange, showToast, ...input };

  return useMemo<ScheduleRowActions>(() => {
    const fail = (error: unknown) =>
      latest.current.showToast({
        title: describeError(error),
        tone: "warning",
      });
    const label = (item: ScheduleEventItem) =>
      `${item.company} · ${item.event.title}`;
    return {
      onOpen: (item) => latest.current.onOpen(item),
      onToggleDone: (item, done) =>
        void window.nestor.tracker
          .run("update_event", { id: item.event.id, done })
          .then((result) =>
            latest.current.showChange(
              done
                ? item.event.kind === "assessment"
                  ? "Marked submitted"
                  : "Marked done"
                : "Marked open",
              result,
              label(item),
            ),
          )
          .catch(fail),
      onUpdateStatus: (item) =>
        latest.current.openDialog({ mode: "outcome", item }),
      onReschedule: (item) =>
        latest.current.openDialog({ mode: "reschedule", item }),
      onEdit: (item) => latest.current.openDialog({ mode: "edit", item }),
      onDelete: (item) =>
        void window.nestor.tracker
          .run("delete_event", { id: item.event.id })
          .then((result) =>
            latest.current.showChange("Deleted", result, label(item)),
          )
          .catch(fail),
      onDownloadIcs: (item) => {
        try {
          downloadScheduleIcs(item);
        } catch (error) {
          fail(error);
        }
      },
    };
  }, []);
}
