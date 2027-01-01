import type {
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import { AnswerField } from "../answers/fields/answer-field";
import { PriorDecisions } from "../profile-answers/prior-decisions";
import type { taskAnswerScope } from "./task-answer";

export function TaskTextAnswer({
  details,
  busy,
  needsRole,
  edit,
  role,
  roleDraft,
  task,
  draft,
}: {
  details: NeedsYouDetails;
  busy: boolean;
  needsRole: boolean;
  edit: (value: Partial<WorkbenchDraft>) => void;
  role: NeedsYouDetails["applications"][number] | undefined;
  roleDraft: ReturnType<typeof taskAnswerScope>["roleDraft"];
  task: NeedsYouTask;
  draft: WorkbenchDraft;
}) {
  return (
    <>
      <PriorDecisions
        decisions={details.priorDecisions}
        disabled={busy || needsRole}
        onUse={(answer) =>
          edit({
            answer,
            ...(details.applications.length > 1 && role ? roleDraft : {}),
          })
        }
        question={task}
      />
      <AnswerField
        disabled={busy || needsRole}
        labelHidden
        onChange={(answer) =>
          edit({
            answer,
            ...(details.applications.length > 1 && role ? roleDraft : {}),
          })
        }
        question={task}
        value={draft.answer}
      />
    </>
  );
}
