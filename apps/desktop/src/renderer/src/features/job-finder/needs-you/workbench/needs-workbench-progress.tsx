import { useAnswerProgress } from "../progress/answer-progress";
import type { AnswerFollowUp } from "../progress/answer-progress-types";
import { AnswerProgressRows } from "../progress/answer-progress-rows";
import { NeedsProgressDialog } from "../progress/needs-progress-dialog";

export function NeedsWorkbenchProgress({
  followUp,
  active,
}: {
  followUp: AnswerFollowUp;
  active: boolean;
}) {
  const { recipients, dismiss, retained } = followUp;
  const progress = useAnswerProgress(active ? recipients : null);
  const available =
    active &&
    recipients.length > 0 &&
    !!window.nestor.jobFinder?.applicationsForJobs;
  return (
    <NeedsProgressDialog available={available}>
      {(close) =>
        available ? (
          <AnswerProgressRows
            inDialog
            {...progress}
            recipients={recipients}
            retained={retained}
            onLeave={close}
            onDismiss={() => {
              dismiss(recipients);
              close();
            }}
          />
        ) : (
          <p className="text-sm text-foreground-soft" role="status">
            No continued applications to review.
          </p>
        )
      }
    </NeedsProgressDialog>
  );
}
