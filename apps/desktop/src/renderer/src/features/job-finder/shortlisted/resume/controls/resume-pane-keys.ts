import type { KeyboardEvent } from "react";
import type { ResumeDraft, ResumeViewMode } from "@nestor/contracts";
import {
  ASSISTANT_PANEL,
  isEditableShortcutTarget,
} from "@renderer/lib/shortcut-events";
import type { ResumePaneProps } from "../resume-pane-model";

interface ResumePaneKeys {
  props: ResumePaneProps;
  draft: ResumeDraft | null;
  writing: boolean;
  busy: boolean;
  ready: boolean;
  canApprove: boolean;
  letterReady: boolean;
  chooseView: (next: ResumeViewMode | "changes") => void;
  setExpandedReview: (value: string | null) => void;
  setLetterOpen: (value: boolean) => void;
}

export function handleResumePaneKeys(
  event: KeyboardEvent,
  context: ResumePaneKeys,
) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey)
    return;
  const target = event.target;
  const inDialog =
    target instanceof HTMLElement && Boolean(target.closest('[role="dialog"]'));
  if (inDialog) return;
  const inEditable =
    isEditableShortcutTarget(target) ||
    (target instanceof HTMLElement && Boolean(target.closest(ASSISTANT_PANEL)));
  const key = event.key.toLowerCase();
  if (handleReadingShortcut(event, context, { key, inEditable })) return;
  handleHistoryShortcut(event, context, key);
}

function handleReadingShortcut(
  event: KeyboardEvent,
  {
    draft,
    writing,
    busy,
    canApprove,
    letterReady,
    props,
    chooseView,
    setExpandedReview,
    setLetterOpen,
  }: ResumePaneKeys,
  { key, inEditable }: { key: string; inEditable: boolean },
) {
  // Quiet single-key reading shortcuts when not typing in a field:
  // 1=Resume, 2=Edit, 3=Changes, 4=Cover letter, A=Approve.
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !inEditable &&
    draft &&
    !writing
  ) {
    if (key === "1") {
      event.preventDefault();
      chooseView("read");
      return true;
    }
    if (key === "2") {
      event.preventDefault();
      chooseView("edit");
      return true;
    }
    if (key === "3") {
      event.preventDefault();
      chooseView("changes");
      return true;
    }
    if (key === "4" && letterReady) {
      event.preventDefault();
      setExpandedReview(null);
      setLetterOpen(true);
      return true;
    }
    if (
      key === "a" &&
      !event.repeat &&
      canApprove &&
      !busy &&
      !props.approving &&
      !props.approvingAndApplying &&
      !props.applying
    ) {
      event.preventDefault();
      props.onApprove();
      return true;
    }
  }
  return false;
}

function handleHistoryShortcut(
  event: KeyboardEvent,
  { draft, busy, ready, writing, props }: ResumePaneKeys,
  key: string,
) {
  const { target } = event;
  const { view } = props;
  if (!draft || busy || !ready || writing || !(event.metaKey || event.ctrlKey))
    return;
  // Revision notes and uncommitted review fields have their own native undo.
  if (
    target instanceof HTMLElement &&
    target.matches("input, textarea, [contenteditable=true]") &&
    !target.dataset.resumeEditorTarget
  )
    return;
  if (key !== "z" && !(event.ctrlKey && key === "y")) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.shiftKey || key === "y") view.redo?.();
  else view.undo?.();
}
