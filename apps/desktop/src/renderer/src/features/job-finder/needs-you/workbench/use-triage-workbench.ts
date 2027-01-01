import type { NeedsYouTriage } from "@nestor/contracts";
import { type ReactNode } from "react";
import { type AnswerFollowUp } from "../progress/answer-progress";
import { useOpenPageTasks } from "../browser-steps/page-steps";
import { useSettledCards } from "./cards/settled-cards";
import { triageAnswerActions } from "./selection/triage-answer-actions";
import { triageCardRenderers } from "./cards/triage-card-renderers";
import {
  triageBulkActions,
  triageSelectionActions,
  triageSkipAction,
} from "./selection/triage-queue-actions";
import { triageSectionJumps } from "./triage-section-jumps";
import { triageSelectedItems } from "./selection/triage-selected-items";
import { useRunUndo, useUndoableAction } from "./use-triage";
import { useTriageFocus } from "./use-triage-focus";
import { useTriageGroups } from "./use-triage-groups";
import { useTriageSelectionState } from "./selection/use-triage-selection-state";

/** A double click can land on a different employer after the first answer saves. */

/**
 * Show shared questions first, followed by employer-specific decisions,
 * browser steps and any writing or files the person still needs to supply.
 */

export type TriageWorkbenchProps = {
  followUp: AnswerFollowUp;
  triage: NeedsYouTriage;
  setTriage: (update: (value: NeedsYouTriage) => NeedsYouTriage) => void;
  refresh: () => Promise<void>;
  /** Above the buckets: AI account and other notices. */
  notices?: ReactNode;
};

export function useTriageWorkbench(props: TriageWorkbenchProps) {
  const { triage, setTriage, refresh, followUp } = props;
  const openPages = useOpenPageTasks(triage.onPage.length > 0);
  const undoable = useUndoableAction(refresh, followUp.onUndo);
  const runUndo = useRunUndo(refresh, followUp.onUndo);
  const settled = useSettledCards();
  const editor = useTriageSelectionState();
  const groups = useTriageGroups({ triage });
  const focus = useTriageFocus({ ...groups, ...editor, triage });
  const actions = triageSelectionActions({ setTriage, ...editor });
  const picked = triageSelectedItems({
    ...editor,
    ...groups,
    ...focus,
    triage,
  });
  const { skip } = triageSkipAction({
    ...actions,
    settled,
    undoable,
    toggle: picked.toggle,
  });
  const bulk = triageBulkActions({
    ...editor,
    ...actions,
    ...picked,
    settled,
    undoable,
  });
  const answers = triageAnswerActions({
    ...actions,
    ...groups,
    ...editor,
    ...picked,
    undoable,
    setRecipients: followUp.setRecipients,
    settled,
    refresh,
    triage,
  });
  const render = triageCardRenderers({
    ...editor,
    ...picked,
    ...answers,
    ...bulk,
    ...focus,
    skip,
    settled,
    runUndo,
    openPages,
    drop: actions.drop,
  });
  const sections = triageSectionJumps({ ...groups, triage });
  return {
    editor,
    groups,
    focus,
    picked,
    bulk,
    skip,
    render,
    sections,
    runUndo,
  };
}

export type TriageWorkbenchModel = ReturnType<typeof useTriageWorkbench>;
