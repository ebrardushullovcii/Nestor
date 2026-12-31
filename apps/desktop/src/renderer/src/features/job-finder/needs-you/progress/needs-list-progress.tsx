import { Button } from "@renderer/components/ui/button";
import { AnswerProgressRows } from "./answer-progress-rows";
import type { AnswerFollowUp } from "./answer-progress-types";
import { NeedsProgressDialog } from "./needs-progress-dialog";
import type { useNeedsListApplications } from "../list/use-needs-list-applications";

export function NeedsListProgress({
  followUp,
  applications,
  alerts,
}: {
  followUp: AnswerFollowUp;
  applications: ReturnType<typeof useNeedsListApplications>;
  alerts: {
    progressError: string | null;
    checkingProgress: boolean;
    refreshAfterAnswer: () => Promise<void>;
  };
}) {
  const { showProgress, queues, progress } = applications;
  const { progressError, checkingProgress, refreshAfterAnswer } = alerts;
  const available =
    showProgress &&
    Boolean(progressError || checkingProgress || queues.progress.length);
  return (
    <NeedsProgressDialog available={available}>
      {(close) => {
        if (showProgress && progressError)
          return (
            <div
              className="flex flex-wrap items-center gap-2 text-sm"
              role="alert"
            >
              Couldn’t check application progress.
              <Button
                size="sm"
                variant="soft"
                onClick={() => void refreshAfterAnswer()}
              >
                Try again
              </Button>
            </div>
          );
        return available ? (
          <AnswerProgressRows
            inDialog
            {...progress}
            recipients={queues.progress}
            retained={followUp.retained}
            onLeave={close}
            onDismiss={() => {
              followUp.dismiss(queues.progress);
              close();
            }}
          />
        ) : (
          <p className="text-sm text-foreground-soft" role="status">
            No continued applications to review.
          </p>
        );
      }}
    </NeedsProgressDialog>
  );
}
