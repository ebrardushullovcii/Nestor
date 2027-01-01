import { TextLink } from "@renderer/components/ui/text-link";
import { Link } from "react-router-dom";
import { handoffText } from "../../shared/notices/handoff-text";
import { itemDetailsRoute } from "../../shared/triage-format";
import { siteCheck } from "../../shared/notices/work-through";
import { SourceNeedPane } from "./source-need-pane";
import { siteHost } from "./task-answer-copy";

import { TaskPaneItem } from "./task-pane-item";
import type { TaskPaneProps } from "./task-pane-props";
import type { TaskPaneFlow } from "./use-task-pane-flow";
export function TaskPaneContent({
  props,
  flow,
}: {
  props: TaskPaneProps;
  flow: TaskPaneFlow;
}) {
  const { id } = props;
  const { details, loaded } = flow.editor;
  const task = details?.task;
  const { linkedRoleFinished } = flow.scope;
  const { hasSharedDraft, openedForAnotherRole } = flow.flags;
  const { checks } = flow.page;
  return !loaded ? (
    <p role="status">Loading question…</p>
  ) : !task || (task.kind === "question" && !details.applications.length) ? (
    <p>This item is no longer waiting for you.</p>
  ) : linkedRoleFinished ? (
    <div className="grid gap-3 text-sm">
      <p>This application is no longer waiting for this answer.</p>
      <TextLink asChild>
        <Link to={itemDetailsRoute(id)}>See who still needs an answer</Link>
      </TextLink>
    </div>
  ) : hasSharedDraft ? (
    <div className="grid gap-3 text-sm">
      <p>
        This question already has a draft for more than one role. Review it
        before continuing.
      </p>
      <TextLink asChild>
        <Link to={itemDetailsRoute(id)}>Review saved selection</Link>
      </TextLink>
    </div>
  ) : openedForAnotherRole ? (
    <div className="grid gap-3 text-sm">
      <h2 className="font-medium">{handoffText(task.prompt, null)}</h2>
      <p>
        This request is shared. You have an unfinished{" "}
        {task.input === "file" ? "file selection" : "answer"} for another
        application. Finish or clear it before answering here.
      </p>
      <TextLink asChild>
        <Link to={itemDetailsRoute(id)}>Review saved selection</Link>
      </TextLink>
    </div>
  ) : task.source ? (
    <SourceNeedPane
      check={siteCheck(checks, [task.id])}
      host={siteHost(task.source.url)}
      prompt={task.prompt}
      site={{
        id: task.id,
        kind: "site",
        siteKind: task.kind === "captcha" ? "captcha" : "sign_in",
        label: task.source.label,
        taskIds: [task.id],
        sources: [{ id: task.source.id, url: task.source.url }],
      }}
    />
  ) : (
    <TaskPaneItem props={props} flow={flow} details={details} task={task} />
  );
}
