import type {
  NeedsYouAnswerGroup,
  NeedsYouTriage,
  NeedsYouTriageItem,
} from "@nestor/contracts";
import {
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
} from "@nestor/contracts";
import { isOlderItem } from "../../../shared/triage-format";
import type { WorkbenchItem } from "../../answers/role-answers/employer-review-card";

/** A shared card is older backlog only once its newest member is old. */
export const olderGroup = (group: NeedsYouAnswerGroup, now: number) =>
  isOlderItem(group.newestOpenedAt ?? group.oldestOpenedAt, now);

export const olderItem = (item: NeedsYouTriageItem, now: number) =>
  isOlderItem(item.task.openedAt, now);

/** Every unit on the workbench, as the bulk bar and quick chips see them. */
export function units(
  triage: NeedsYouTriage,
  writes: WorkbenchItem[],
  now: number,
) {
  const answer = triage.answerOnce.map((group) => ({
    ids: group.taskIds,
    roles: group.applications.map((role) => role.id),
    waiting: group.waiting,
    closed: group.closed,
    antiBot: false,
    roleSpecific: group.suggestedScope === "employer",
    question: !group.closed && !group.draft?.answer.trim(),
    rechecking: group.rechecking,
    older: olderGroup(group, now),
  }));
  const items = [
    ...triage.onPage.flatMap((group) => group.items),
    ...writes,
  ].map((item: WorkbenchItem) => ({
    ids: item.review?.taskIds ?? [item.task.id],
    roles: item.applications.map((role) => role.id),
    waiting: item.waiting,
    closed: item.closed,
    antiBot: item.antiBot,
    // An eligibility decision is a choice about applying, not an answer.
    roleSpecific: item.bucket === "write_upload" && !isEligibilityChoice(item),
    question:
      item.bucket === "write_upload" &&
      item.task.kind === "question" &&
      !item.closed &&
      !item.draft?.answer.trim() &&
      item.task.input !== "file" &&
      !isStepHandoverPrompt(item.task.prompt) &&
      !isUploadRepairPrompt(item.task.prompt) &&
      !isEligibilityChoice(item),
    rechecking: item.rechecking,
    older: olderItem(item, now),
  }));
  return [...answer, ...items];
}

/**
 * An employer's own question with a short set of choices. It is answered,
 * not written or uploaded, so it gets its own bucket beside the reusable
 * ones. Its scope and records stay as the asking model left them.
 */
export function isEmployerChoice(item: NeedsYouTriageItem): boolean {
  const { task } = item;
  return (
    task.kind === "question" &&
    (task.input === "boolean" ||
      task.input === "choice" ||
      task.input === "multi_choice") &&
    !isStepHandoverPrompt(task.prompt) &&
    !isUploadRepairPrompt(task.prompt) &&
    !isEligibilityConflictConfirmKey(task.key)
  );
}

export const writeKey = (item: NeedsYouTriageItem) => `write:${item.task.id}`;

export const isEligibilityChoice = (item: NeedsYouTriageItem) =>
  isEligibilityConflictConfirmKey(item.task.key);

export const isWritingOrUpload = (item: NeedsYouTriageItem) =>
  !isEligibilityChoice(item) && !isEmployerChoice(item);

export function cardOrder(
  triage: NeedsYouTriage,
  writes: WorkbenchItem[],
): string[] {
  return [
    ...triage.answerOnce.map((group) => group.key),
    ...writes.filter(isEmployerChoice).map(writeKey),
    ...writes.filter(isEligibilityChoice).map(writeKey),
    ...writes.filter(isWritingOrUpload).map(writeKey),
  ];
}

export type TriageUnit = ReturnType<typeof units>[number];
