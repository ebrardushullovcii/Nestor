import { changesApplicationStatus, type JobChange } from "@nestor/contracts";

/** The tracker includes queued/unsent applications as well as sent ones. */
export function affectsTracker(change: JobChange): boolean | "immediate" {
  // Keep edits, Undo and receipt checks in sync with the detail pane.
  // Frequent form edits and model progress still use the coalesced refresh.
  if (change.cause === "tracker" || change.deliveryChanged) return "immediate";
  return (
    // Every write that can move an application between lanes: the one
    // policy each screen that shows a status reads again on.
    changesApplicationStatus(change) ||
    change.cause === "application_progress" ||
    change.stages.includes("resume") ||
    change.stages.includes("applied")
  );
}
