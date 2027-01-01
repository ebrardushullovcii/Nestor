import { type ApplicationDetails } from "@nestor/contracts";
import { type ActionNeeded } from "../handoff/action-needed";
import { ActionNeededLine } from "../handoff/action-needed-line";
import type { ApplyActionsProps } from "./application-action-types";

export function ApplicationActionNotes({
  unconfirmed,
  application,
  line,
  props,
  needsAggressiveResumeReview,
}: {
  unconfirmed: boolean;
  application: ApplicationDetails["application"];
  line: ActionNeeded | null;
  props: ApplyActionsProps;
  needsAggressiveResumeReview: boolean;
}) {
  return (
    <>
      {/* An unconfirmed send already says what to do above its buttons. */}
      {line && !unconfirmed && !props.hideActionNeededLine ? (
        <ActionNeededLine compact line={line} />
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
