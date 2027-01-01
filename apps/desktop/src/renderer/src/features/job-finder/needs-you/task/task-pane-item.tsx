import {
  isStepHandoverPrompt,
  type NeedsYouDetails,
  type NeedsYouTask,
} from "@nestor/contracts";
import { ActionNeededLine } from "../../application-detail/handoff/action-needed-line";

import { ConfirmPageStep } from "../browser-steps/confirm-page-step";
import { MatchingRoles } from "../answers/shared-answers/matching-roles";
import { taskActionLine } from "./task-answer-copy";
import { TaskBrowserStep } from "../browser-steps/task-browser-step";
import { TaskFileAnswer } from "./task-file-answer";
import { TaskPaneRelatedActions } from "./task-pane-related-actions";
import { TaskQuestionHeading } from "./task-question-heading";
import { TaskRememberAnswer } from "./task-remember-answer";
import { TaskRoleSelection } from "./task-role-selection";
import { TaskTextAnswer } from "./task-text-answer";

import type { NeedsYouDetails, NeedsYouTask } from "@nestor/contracts";
import type { TaskPaneProps } from "./task-pane-props";
import type { TaskPaneFlow } from "./use-task-pane-flow";
import { handoffText } from "../../shared/notices/handoff-text";
import { OwnBrowserFinish } from "../browser-steps/own-browser-finish";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";
type ItemProps = {
  props: TaskPaneProps;
  flow: TaskPaneFlow;
  details: NeedsYouDetails;
  task: NeedsYouTask;
};

export function TaskPaneItem({ props, flow, details, task }: ItemProps) {
  const { id, onEditing } = props;
  const {
    editor,
    scope,
    actions,
    page: { record },
  } = flow;
  const { role } = scope;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 [&>*]:min-w-0 [&>button]:justify-self-start">
      <div className="grid gap-1">
        <ActionNeededLine
          line={taskActionLine(details, record)}
          parked={!!task.parkedAt}
        />
      </div>
      {task.kind === "question" ? (
        // The question is the pane's title; the job it is for and why
        // it was asked sit under it, quieter.
        <TaskQuestionHeading
          task={task}
          record={record}
          role={role}
          details={details}
        />
      ) : (
        <div className="text-sm text-foreground-soft">
          {details.applications.map((application) => (
            <p key={application.id}>
              {application.title} · {application.company}
              {application.location ? ` · ${application.location}` : ""}
            </p>
          ))}
        </div>
      )}
      <TaskRoleSelection
        {...editor}
        {...scope}
        id={id}
        details={details}
        task={task}
      />
      <TaskItemAction {...{ props, flow, details, task }} />
      <TaskPaneRelatedActions
        {...editor}
        {...actions}
        {...{ details, props, task, id, onEditing }}
      />
    </div>
  );
}

function TaskItemAction({ props, flow, details, task }: ItemProps) {
  const { id, onResolved } = props;
  const { editor, scope, actions, page } = flow;
  const { draft } = editor;
  const { perApplication, allSites } = scope;
  return task.kind === "question" && isStepHandoverPrompt(task.prompt) ? (
    <ConfirmPageStep {...editor} {...scope} {...actions} details={details} />
  ) : task.kind === "question" ? (
    <>
      {task.input === "file" ? (
        <TaskFileAnswer
          {...editor}
          {...scope}
          {...actions}
          details={details}
          task={task}
        />
      ) : (
        <TaskTextAnswer
          {...editor}
          {...scope}
          {...actions}
          details={details}
          task={task}
        />
      )}
      <TaskRememberAnswer
        {...editor}
        {...scope}
        {...actions}
        details={details}
        task={task}
      />
      {draft.remember && draft.answer.trim() && !perApplication ? (
        <MatchingRoles
          details={details}
          draft={draft}
          allSites={!!draft.workbench || allSites}
        />
      ) : null}
    </>
  ) : task.blockedUrl ? (
    <BlockedTaskStep {...editor} {...actions} {...page} task={task} id={id} />
  ) : (
    <TaskBrowserStep
      {...editor}
      {...actions}
      {...page}
      task={task}
      id={id}
      onResolved={onResolved}
    />
  );
}

function BlockedTaskStep({
  task,
  record,
  busy,
  act,
  openInNestor,
  id,
  single,
  settle,
}: {
  task: NeedsYouTask;
  record: ReturnType<typeof useWaitingApplication>;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  openInNestor: (blocked: boolean) => Promise<void>;
  id: number;
  single: NeedsYouDetails["applications"][number] | null;
  settle: (applicationId: number, sent: boolean) => Promise<void>;
}) {
  return (
    <>
      <h2 className="font-medium">Finish it in your own browser</h2>
      <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
        {handoffText(task.prompt, record)}
      </p>
      <OwnBrowserFinish
        blockedUrl={task.blockedUrl!}
        disabled={busy}
        onOpen={(browser) =>
          void act(async () => {
            if (browser === "nestor") return openInNestor(true);
            if (!(await window.nestor.needsYou.run("open_need", { id })))
              throw new Error("This job link could not be opened.");
          })
        }
        onSettle={
          single ? (sent) => void act(() => settle(single.id, sent)) : null
        }
        record={single ? record : null}
      />
    </>
  );
}
