export type { RescoreSelection } from "./rescore-preview-props";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";
import { RefreshCw } from "lucide-react";
import { plural } from "../lists";
import { rescoreConfirmation } from "./rescore-confirmation";
import { renderRescorePreview } from "./rescore-preview-content";
import type { RescoreSavedJobsProps } from "./rescore-preview-props";
import { useRescorePreview } from "./use-rescore-preview";

/**
 * "Re-score saved jobs": asks for fresh fit scores on jobs already found.
 * The first press only opens a preview of what would run (which jobs, how
 * many, and the estimated OpenCode Go allowance); nothing is queued until
 * the person confirms there.
 */
export function RescoreSavedJobs(props: RescoreSavedJobsProps) {
  const workflow = useRescorePreview({ props });
  const confirmation = rescoreConfirmation({ props, workflow });
  const {
    open,
    preview,
    rowCount,
    scope,
    selection,
    openPreview,
    close,
    submitting,
    canConfirm,
  } = workflow;
  const { confirm } = confirmation;
  // With no saved job the action is not offered; a preview already open
  // stays until the person closes it (it then reads 0 jobs).
  if (!props.available && !open) return null;

  const confirmLabel = preview
    ? rowCount > 0
      ? scope === "missing_and_stale" && !selection
        ? `Score ${plural(rowCount, "job")}`
        : `Re-score ${plural(rowCount, "job")}`
      : "Nothing to re-score"
    : scope === "missing_and_stale" && !selection
      ? "Score jobs"
      : "Re-score jobs";
  return (
    <>
      {props.available ? (
        <HintTip content="Preview which saved jobs will get a fresh fit score and the estimated cost before you confirm.">
          <Button
            onClick={() => openPreview(null)}
            size="toolbar"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Re-score saved jobs
          </Button>
        </HintTip>
      ) : null}
      <Dialog
        closeLabel="Cancel re-score"
        description="Asks for a fresh fit score on jobs you already found. Nothing runs until you confirm."
        footer={
          <>
            <Button onClick={close} size="sm" type="button" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={!canConfirm}
              onClick={() => void confirm()}
              size="sm"
              type="button"
            >
              {submitting ? "Starting…" : confirmLabel}
            </Button>
          </>
        }
        onClose={close}
        open={open}
        title={selection ? "Re-score selected jobs" : "Re-score saved jobs"}
      >
        {renderRescorePreview({ props, workflow })}
      </Dialog>
    </>
  );
}
