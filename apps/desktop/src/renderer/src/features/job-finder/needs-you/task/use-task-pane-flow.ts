import type { NeedsYouDetails } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useEffect, useLayoutEffect, useState } from "react";
import { captchaFormUrl } from "../../application-detail/handoff/action-needed";
import { useListDetailRegionId } from "../../lists";
import { HOLD_MS } from "../../lists/windowing/use-store-list";
import { useWorkThrough } from "../../shared/notices/work-through";
import { createTaskAnswerAction, taskAnswerScope } from "./task-answer";
import { describeError } from "./task-answer-copy";
import { useTaskDraftSaving, useTaskPaneDraft } from "./use-task-pane-draft";
import { useWaitingApplication } from "../list/detail/use-waiting-application";

import type { TaskPaneProps } from "./task-pane-props";
export function useTaskPaneFlow(props: TaskPaneProps) {
  const { id, onEditing, onResolved } = props;
  const detailId = useListDetailRegionId();
  const { showToast } = useToast();
  const editor = useTaskPaneDraft({ props, id });
  const { details, loaded, setBusy, setError, setStatus, answering, live } =
    editor;
  const draftActions = useTaskDraftSaving({ ...editor, id, onEditing });
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await action();
    } catch (reason) {
      answering.current = false;
      setError(describeError(reason));
    } finally {
      if (live.current && !answering.current) setBusy(false);
    }
  }

  const scope = taskAnswerScope({ ...editor, props, id });
  const { sharedQuestion } = scope;
  const { answer } = createTaskAnswerAction({
    ...editor,
    ...scope,
    ...draftActions,
    id,
    onResolved,
  });
  const task = details?.task;
  const draftConflicts = taskDraftConflicts(
    details,
    sharedQuestion,
    props.forApplicationId,
  );
  const { checks } = useWorkThrough();
  const single =
    details && !task?.source && details.applications.length === 1
      ? details.applications[0]!
      : null;
  const record = useWaitingApplication(single);
  const { available } = usePreparedTaskPane({
    props,
    details,
    loaded,
    single,
    record,
    error: editor.error,
    showToast,
  });
  const formUrl = task ? captchaFormUrl(task, record) : null;
  const browserActions = taskBrowserActions({ id, onResolved, setStatus });
  return {
    detailId,
    editor,
    scope,
    actions: { ...draftActions, ...browserActions, act, answer, showToast },
    page: { checks, single, record, formUrl },
    flags: { available, ...draftConflicts },
  };
}

export type TaskPaneFlow = ReturnType<typeof useTaskPaneFlow>;

function usePreparedTaskPane({
  props,
  details,
  loaded,
  single,
  record,
  error,
  showToast,
}: {
  props: TaskPaneProps;
  details: NeedsYouDetails | null;
  loaded: boolean;
  single: NeedsYouDetails["applications"][number] | null;
  record: ReturnType<typeof useWaitingApplication>;
  error: string | null;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  // Only automatic transitions wait for the progress and lead line.
  // A slow auxiliary read must not block the next answer.
  const preparing = !!props.onPrepared;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!preparing) return;
    const timer = setTimeout(() => setExpired(true), HOLD_MS);
    return () => clearTimeout(timer);
  }, [preparing]);
  const available =
    !!details &&
    (details.task.kind !== "question" || !!details.applications.length);
  const waiting =
    !loaded ||
    (available &&
      !expired &&
      (props.pendingProgress || (!!single && record === undefined)));
  useLayoutEffect(() => {
    if (waiting || !props.onPrepared) return;
    if (error) showToast({ title: error, tone: "warning" });
    props.onPrepared(available);
  }, [waiting, available, error, showToast, props.onPrepared]);
  return { available };
}

function taskBrowserActions({
  id,
  onResolved,
  setStatus,
}: {
  id: number;
  onResolved: TaskPaneProps["onResolved"];
  setStatus: (status: string) => void;
}) {
  /** Opens the waiting page in Nestor's browser; a run under way owns it. */
  async function openInNestor(blocked: boolean) {
    if (
      await window.nestor.needsYou.run(
        "open_need",
        blocked ? { id, browser: "nestor" } : { id },
      )
    )
      return;
    // A run already under way owns its page; it comes back here only if the
    // site still needs the person.
    const now = await window.nestor.needsYou.run("get_need", { id });
    if (!now) {
      onResolved(id, "The browser step is complete. Applications continue.");
    } else if (
      now.applications.some((application) =>
        ["queued", "running"].includes(application.state),
      )
    ) {
      setStatus(
        "Job Finder is opening or working on this application. You can open its tab once it is ready.",
      );
    } else {
      throw new Error("This application tab could not be opened. Try again.");
    }
  }
  /** The person finished it in their own browser and says how it went. */
  async function settle(applicationId: number, sent: boolean) {
    const done = await window.nestor.jobFinder.reportApplicationSend({
      id: applicationId,
      sent,
    });
    if (!done)
      throw new Error(
        "This application had already moved on. Check it in Applications.",
      );
    onResolved(
      id,
      sent
        ? "Moved to Applied."
        : "Marked as not sent. Apply won't send it again by itself.",
    );
  }
  return { openInNestor, settle };
}

function taskDraftConflicts(
  details: NeedsYouDetails | null,
  sharedQuestion: boolean,
  linkedRole: number | null | undefined,
) {
  const saved = details?.draft;
  const destination = saved?.workbench;
  const savedRoles = destination?.applicationIds;
  const text = saved?.answer.trim();
  const hasSharedDraft =
    sharedQuestion &&
    !!text &&
    (saved?.remember ||
      !savedRoles ||
      savedRoles.length !== 1 ||
      (destination?.taskIds?.length ?? 0) > 1);
  const openedForAnotherRole =
    linkedRole &&
    savedRoles?.length &&
    !saved?.remember &&
    text &&
    !savedRoles.includes(linkedRole);

  return { hasSharedDraft, openedForAnotherRole };
}
