import {
  isStepHandoverPrompt,
  type NeedsYouTask,
  type WorkbenchDraft,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
} from "@nestor/contracts";

import { TaskPaneError } from "./task-pane-error";

import { TaskPaneContent } from "./task-pane-content";
import type { TaskPaneProps } from "./task-pane-props";
import { useTaskPaneFlow } from "./use-task-pane-flow";
import { Button } from "@renderer/components/ui/button";
import { eligibilityOption } from "../../shared/triage-format";
/** Each mounted editor belongs to one task. Async reads and saves cannot retarget it. */
export function TaskPane(props: TaskPaneProps) {
  const flow = useTaskPaneFlow(props);
  const { detailId, editor, scope, flags, actions } = flow;
  const { details, loaded, busy, status, draft } = editor;
  const task = details?.task;
  // The list promotes this same keyed editor once its first paint is ready.
  if (props.onPrepared) return null;
  // The action bar is a sibling of the scrolling content.
  const answerForm =
    loaded &&
    flags.available &&
    task?.kind === "question" &&
    !scope.linkedRoleFinished &&
    !flags.hasSharedDraft &&
    !flags.openedForAnotherRole &&
    !task.source &&
    !isStepHandoverPrompt(task.prompt) &&
    (task.input !== "file" || !!draft.answer);
  return (
    <section
      id={detailId}
      inert={busy}
      aria-label="Task details"
      aria-busy={!loaded || busy}
      data-toast-keep-clear={task?.kind === "question" || undefined}
      data-needs-detail-id={task?.id}
      className="surface-panel-shell flex min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
    >
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-4 scroll-edge-shadow [--scroll-edge-inset:1rem]"
        data-task-pane-scroll
      >
        <TaskPaneContent props={props} flow={flow} />
        {status ? (
          <p role="status" className="mt-4 text-sm text-foreground-soft">
            {status}
          </p>
        ) : null}
        <TaskPaneError
          {...editor}
          {...actions}
          id={props.id}
          onEditing={props.onEditing}
        />
      </div>
      {/* The pane's one way forward, so it is the filled action, pinned
          at the card's bottom edge. */}
      {answerForm ? (
        <TaskAnswerFooter {...editor} {...scope} {...actions} task={task} />
      ) : null}
    </section>
  );
}

function TaskAnswerFooter({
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
