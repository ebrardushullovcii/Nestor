import { type ApplicationDetails } from "@nestor/contracts";
import { type ActionNeeded } from "./action-needed";
import { ActionNeededLine } from "./action-needed-line";
import type { ApplyActionsProps } from "./application-action-types";

export function ApplicationActionNotes({
  unconfirmed,
  checkDescription,
  application,
  line,
  props,
  needsAggressiveResumeReview,
}: {
  unconfirmed: boolean;
  checkDescription: string | null;
  application: ApplicationDetails["application"];
  line: ActionNeeded | null;
  props: ApplyActionsProps;
  needsAggressiveResumeReview: boolean;
}) {
  return (
    <>
      {unconfirmed && checkDescription ? (
        <p className="max-w-prose text-sm text-foreground">
          {checkDescription}{" "}
          {application.receiptCheckInterruption
            ? "Use Check with AI to try again without resending."
            : "Check the employer’s site or your email, then mark what you find. Checking again won’t resend the application."}
        </p>
      ) : line && !props.hideActionNeededLine ? (
        <ActionNeededLine line={line} />
      ) : null}
      {application.resumeApprovalRequired && needsAggressiveResumeReview ? (
        <p className="text-sm text-foreground-soft">
          {application.state === "needs_you"
            ? "You can answer now. Apply also needs your approval of this Aggressive resume."
            : "Your answers are saved. Review the proposed changes to your Aggressive resume."}
        </p>
      ) : null}
    </>
  );
}
