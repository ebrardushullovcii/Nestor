import { plural } from "../../lists";
import type { RescoreSavedJobsProps } from "./rescore-preview-props";
import type { useRescorePreview } from "./use-rescore-preview";
import { describeError } from "./use-rescore-preview";

export function rescoreConfirmation(input: {
  props: RescoreSavedJobsProps;
  workflow: ReturnType<typeof useRescorePreview>;
}) {
  const { props } = input;
  const {
    showToast,
    scope,
    selection,
    setSubmitting,
    setSubmitError,
    openInstanceRef,
    submittingRef,
    close,
    frozenIds,
    canConfirm,
  } = input.workflow;
  const confirm = async () => {
    if (!canConfirm || submittingRef.current) return;
    const instance = openInstanceRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = selection
        ? await window.nestor.jobs.run("rescore_selected_jobs", {
            ids: frozenIds,
          })
        : await window.nestor.jobs.run("rescore_saved_jobs", { scope });
      submittingRef.current = false;
      setSubmitting(false);
      if (instance !== null && openInstanceRef.current === instance) {
        close();
        if (selection && result.queued > 0) props.onSelectedQueued?.();
      }
      showToast({
        id: "find-jobs-rescore",
        title:
          result.queued > 0
            ? scope === "missing_and_stale" && !selection
              ? `Scoring ${plural(result.queued, "missing or stale job")}`
              : `Re-scoring ${plural(result.queued, "saved job")}`
            : "No saved jobs needed a new score",
        ...(result.queued > 0
          ? {
              tone: "success" as const,
              description:
                "Current scores stay in the list until each new one arrives.",
            }
          : {}),
      });
    } catch (error) {
      submittingRef.current = false;
      setSubmitting(false);
      const message = describeError(error, "Couldn’t start the re-score.");
      // A failure stays next to the button it concerns. Once that dialog is
      // gone (closed, or closed and opened again), the toast is the only
      // place left to say it.
      if (instance !== null && openInstanceRef.current === instance) {
        setSubmitError(message);
      } else {
        showToast({
          id: "find-jobs-rescore",
          title: "Couldn’t start the re-score",
          tone: "warning",
          description: message,
        });
      }
    }
  };
  return { confirm };
}
