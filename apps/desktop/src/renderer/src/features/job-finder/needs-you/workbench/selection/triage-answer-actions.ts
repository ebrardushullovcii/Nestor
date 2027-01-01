import type {
  NeedsYouAnswerGroup,
  NeedsYouTriage,
  NeedsYouTriageItem,
} from "@nestor/contracts";
import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  isEligibilityConflictConfirmKey,
} from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import {
  eligibilityAlwaysToast,
  plural,
  shortItem,
} from "../../../shared/triage-format";
import type { AnswerFollowUp } from "../../progress/answer-progress";
import type { ScopedAnswer } from "../../answers/shared-answers/scoped-answer";
import type { useSettledCards } from "../cards/settled-cards";
import { writeKey } from "../cards/triage-card-order";
import { answerReceipt } from "./triage-command-copy";
import type { useUndoableAction } from "../use-triage";
import { runTriage } from "../use-triage";

export function triageAnswerActions({
  act,
  nextAfter,
  undoable,
  setRecipients,
  settled,
  drop,
  setFocusNext,
  toggle,
  refresh,
  triage,
}: {
  act: (work: () => Promise<boolean>) => Promise<boolean>;
  nextAfter: (key: string) => string | null;
  undoable: ReturnType<typeof useUndoableAction>;
  setRecipients: AnswerFollowUp["setRecipients"];
  settled: ReturnType<typeof useSettledCards>;
  drop: (ids: readonly number[]) => void;
  setFocusNext: Dispatch<
    SetStateAction<{ from: string; to: string | null } | null>
  >;
  toggle: (ids: readonly number[], on: boolean) => void;
  refresh: () => Promise<void>;
  triage: NeedsYouTriage;
}) {
  const answerGroup = (
    group: NeedsYouAnswerGroup,
    { answer, scope, target, applicationIds, draftRevision }: ScopedAnswer,
  ) =>
    act(async () => {
      const next = nextAfter(group.key);
      const chosenRoles = new Set(applicationIds);
      const roles = group.applications.filter(
        (role) => scope === "global" || chosenRoles.has(role.id),
      );
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: group.taskIds,
            draftRevision,
            answer,
            answerScope: scope,
            // null keeps it to saved answers; no Profile field is written.
            ...(scope === "global"
              ? { profileTarget: target }
              : { applicationIds }),
          }),
        (result) =>
          answerReceipt(result, group.lead, scope === "global" ? [] : roles),
      );
      if (done)
        setRecipients(done.recipients ?? roles, done.undoId, {
          question: shortItem(group.lead),
          value: answer,
        });
      if (done && scope === "global" && !done.leftOpen.length) {
        settled.settle(group.key, {
          label: done.queued
            ? `Saved · ${plural(done.queued, "application continues", "applications continue")}`
            : "Saved",
          undoId: done.undoId,
        });
        drop(group.taskIds);
        setFocusNext({ from: group.key, to: next });
      } else if (done) {
        toggle(group.taskIds, false);
        await refresh();
        setFocusNext({ from: group.key, to: next });
      }
      return done !== null;
    });
  const answerItem = (
    item: NeedsYouTriageItem,
    answer: string,
    applicationIds: number[],
    draftRevision?: number,
  ) =>
    act(async () => {
      const always =
        answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
          ? item.task.eligibilityContinuation
          : undefined;
      const recipients = always?.applicationIds ?? applicationIds;
      const selectedRoles = new Set(recipients);
      const affected = always
        ? triage.writeUpload.flatMap((row) => row.applications)
        : item.applications;
      const roles = affected.filter((role) => selectedRoles.delete(role.id));
      const next = nextAfter(writeKey(item));
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: [item.task.id],
            ...(draftRevision === undefined ? {} : { draftRevision }),
            answer,
            answerScope: "employer",
            applicationIds: recipients,
          }),
        (result) =>
          isEligibilityConflictConfirmKey(item.task.key)
            ? answer === ELIGIBILITY_CONFLICT_SKIP_ANSWER
              ? "Skipped this job."
              : answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
                ? eligibilityAlwaysToast(result.resolved)
                : "Confirmed for this job."
            : answerReceipt(result, item.task, roles),
      );
      if (done) {
        setRecipients(done.recipients ?? roles, done.undoId, {
          question: shortItem(item.task),
          value: answer,
        });
        toggle([item.task.id], false);
        await refresh();
        setFocusNext({ from: writeKey(item), to: next });
      }
      return done !== null;
    });
  return { answerGroup, answerItem };
}
