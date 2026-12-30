import type { NeedsYouTask, WorkbenchDraft } from "@nestor/contracts";
import { ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { eligibilityOption } from "../../shared/triage-format";

export function TaskAnswerFooter({
  busy,
  needsRole,
  draft,
  act,
  answer,
  answered,
  task,
}: {
  busy: boolean;
  needsRole: boolean;
  draft: WorkbenchDraft;
  act: (action: () => Promise<void>) => Promise<void>;
  answer: () => Promise<void>;
  answered: boolean;
  task: NeedsYouTask;
}) {
  return (
    <div
      className="shrink-0 border-t border-(--surface-panel-border) bg-(--surface-panel-shell) px-5 py-2.5"
      data-task-pane-footer
    >
      <Button
        disabled={busy || needsRole || !draft.answer.trim()}
        onClick={() => void act(answer)}
        variant="primary"
      >
        {busy
          ? answered
            ? "Saved"
            : "Saving…"
          : task.eligibilityContinuation &&
              draft.answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
            ? eligibilityOption(task, draft.answer)
            : "Save and continue"}
      </Button>
    </div>
  );
}
