import {
  CLOSED_TRACKER_STATUSES,
  TRACKER_STATUS_LABEL,
  type TrackerSelectionInput,
  type TrackerStatus,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "../use-application";
import { useTrackerChangeToast } from "./tracker-change-toast";

/** Moves applications to a status, says so, and offers Undo. */
export function useSetStatus() {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  return async (selection: TrackerSelectionInput, status: TrackerStatus) => {
    if (status === "applying" || status === "not_sent") return;
    try {
      const result = await window.nestor.tracker.run("set_status", {
        selection,
        status,
      });
      showChange(
        result.changed === 0
          ? "Nothing changed"
          : `${result.changed === 1 ? "Moved" : `Moved ${result.changed} applications`} to ${TRACKER_STATUS_LABEL[status]}`,
        result,
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };
}

export function isArchivableStatus(status: TrackerStatus): boolean {
  return status === "not_sent" || CLOSED_TRACKER_STATUSES.includes(status);
}

/** Archives or restores inactive/closed applications while preserving receipts and history. */
export function useSetArchived() {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  return async (selection: TrackerSelectionInput, archived: boolean) => {
    try {
      const result = await window.nestor.tracker.run("set_archived", {
        selection,
        archived,
      });
      showChange(
        result.changed === 0
          ? archived
            ? "Nothing to archive (only inactive or closed applications can be archived)"
            : "Nothing changed"
          : archived
            ? `${result.changed === 1 ? "Archived application" : `Archived ${result.changed} applications`} (receipts kept)`
            : `${result.changed === 1 ? "Restored application" : `Restored ${result.changed} applications`}`,
        result,
      );
      return result.changed;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return 0;
    }
  };
}
