import type { NeedsYouDetails, NeedsYouTask } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { handoffText } from "../../shared/notices/handoff-text";
import { ASK_REASON_LEAD, formatApplications } from "./task-answer-copy";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";

export function TaskQuestionHeading({
  task,
  record,
  role,
  details,
}: {
  task: NeedsYouTask;
  record: ReturnType<typeof useWaitingApplication>;
  role: NeedsYouDetails["applications"][number] | undefined;
  details: NeedsYouDetails;
}) {
  return (
    <header className="grid gap-1.5" data-needs-question-header>
      <h2 className="text-(length:--text-heading-3) font-semibold text-(--text-headline) break-words [overflow-wrap:anywhere]">
        {handoffText(task.prompt, record)}
      </h2>
      <p className="text-sm text-foreground-soft">
        {formatApplications(role ? [role] : details.applications)}
      </p>
      {task.askReason ? (
        <div className="mt-1 grid gap-1 text-sm" data-needs-ask-reason>
          <p className="max-w-prose text-foreground-soft">
            <span className="font-medium text-foreground">
              Why you are asked:{" "}
            </span>
            {task.askReason.check === "pay_permission"
              ? task.askReason.detail
              : task.askReason.check === "question_classification"
                ? "Nestor could not read this question, so it could not check your profile or saved answers."
                : task.askReason.check === "step_not_confirmed"
                  ? "Nestor pressed this step's button once, but the form did not show the next step."
                  : task.askReason.check === "step_handover"
                    ? "Nestor could not prove this button only moves the form to its next step, so pressing it is yours."
                    : task.askReason.check ===
                        "eligibility_conflict_confirmation"
                      ? "A job requirement conflicts with your profile. “Ask for each job” was on when Nestor paused this application. Changing the setting later leaves this decision open."
                      : ASK_REASON_LEAD[task.askReason.kind]}
          </p>
          {task.askReason.detail &&
          task.askReason.check !== "pay_permission" ? (
            <Disclosure summary="What Nestor saw">
              <p className="max-w-prose break-words px-2 pb-1 text-foreground-soft">
                {handoffText(task.askReason.detail, record)}
              </p>
            </Disclosure>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
