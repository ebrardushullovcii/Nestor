import type {
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  reusableAnswerCountry,
} from "@nestor/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  eligibilityAlwaysToast,
  plural,
  shortItem,
} from "../../shared/triage-format";
import type { AnswerReceipt } from "../progress/answer-receipt";
import { draftDestination, siteHost } from "./task-answer-copy";

export function taskAnswerScope({
  details,
  props,
  draft,
  roleId,
  id,
  allSitesCountry,
}: {
  details: NeedsYouDetails | null;
  props: {
    id: number;
    forApplicationId?: number | null;
    pendingProgress?: boolean;
    onPrepared?: ((available: boolean) => void) | undefined;
    onEditing: (editing: boolean) => void;
    onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
    onMissing?: (id: number) => void;
    onPark?: (id: number, parked: boolean) => Promise<boolean>;
  };
  draft: WorkbenchDraft;
  roleId: number | null;
  id: number;
  allSitesCountry: string | null;
}) {
  const country = details ? reusableAnswerCountry(details.task) : null;
  const { sharedQuestion, linkedRoleFinished } = linkedTaskScope(
    details,
    props.forApplicationId,
  );
  const task = details?.task;
  const perApplication =
    !!task && (sharedQuestion || isApplicationAnswer(task, country));
  const byRole =
    perApplication &&
    task?.kind === "question" &&
    (sharedQuestion ||
      task.input === "file" ||
      isStepHandoverPrompt(task.prompt) ||
      !draft.workbench);
  const role = byRole
    ? details?.applications.find((app) => app.id === roleId)
    : undefined;
  const needsRole = byRole && !role;
  const roleDraft = role
    ? {
        remember: false,
        workbench: {
          applicationIds: [role.id],
          taskIds: [id],
          profileTarget: null,
        },
      }
    : {};
  const pageRoles = role ? [role] : [];
  const allSites = !!country && allSitesCountry === country;
  const reuseScope = [
    !allSites && details?.task.scope.siteOrigin
      ? siteHost(details.task.scope.siteOrigin)
      : "all sites",
    country,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    byRole,
    country,
    sharedQuestion,
    perApplication,
    linkedRoleFinished,
    role,
    needsRole,
    roleDraft,
    pageRoles,
    allSites,
    reuseScope,
  };
}

function isApplicationAnswer(task: NeedsYouTask, country: string | null) {
  return (
    country === null ||
    task.answerScope === "employer" ||
    task.input === "file" ||
    isUploadRepairPrompt(task.prompt) ||
    isStepHandoverPrompt(task.prompt) ||
    isEligibilityConflictConfirmKey(task.key)
  );
}

function linkedTaskScope(
  details: NeedsYouDetails | null,
  linkedRole: number | null | undefined,
) {
  // A direct link from one job is scoped to that job. The same task opened
  // from the inbox still offers the usual shared and reusable answer.
  const sharedQuestion =
    linkedRole != null &&
    details?.task.kind === "question" &&
    details.applications.length > 1;
  const linkedRoleFinished =
    linkedRole != null &&
    details?.task.kind === "question" &&
    !details.applications.some((row) => row.id === linkedRole);
  return { sharedQuestion, linkedRoleFinished };
}

export function createTaskAnswerAction({
  needsRole,
  details,
  saveDraft,
  latest,
  role,
  allSites,
  answering,
  id,
  reuseScope,
  setAnswered,
  onResolved,
}: {
  needsRole: boolean;
  details: NeedsYouDetails | null;
  saveDraft: () => Promise<void>;
  latest: RefObject<WorkbenchDraft>;
  role: NeedsYouDetails["applications"][number] | undefined;
  allSites: boolean;
  answering: RefObject<boolean>;
  id: number;
  reuseScope: string;
  setAnswered: Dispatch<SetStateAction<boolean>>;
  onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
}) {
  async function answer() {
    if (needsRole || !details) return;
    await saveDraft();
    const { workbench, remember, revision, answer: text } = latest.current;
    const { task, applications } = details;
    const always =
      text === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER
        ? task.eligibilityContinuation
        : undefined;
    // A Workbench draft already has a destination. Ordinary items start
    // with just the displayed roles, even when they span several employers.
    const selected =
      always?.applicationIds ??
      (workbench && !remember
        ? workbench.applicationIds
        : role
          ? [role.id]
          : undefined);
    const scope = selected
      ? "employer"
      : !remember
        ? "listed"
        : workbench || allSites
          ? "global"
          : "remember";
    answering.current = true;
    const result = await window.nestor.needsYou.triage(
      "answer_needs_you_group",
      {
        taskIds: workbench?.taskIds ?? [id],
        answer: text,
        draftRevision: revision,
        answerScope: scope,
        ...(scope === "global"
          ? { profileTarget: workbench?.profileTarget ?? null }
          : scope === "listed"
            ? { applicationIds: applications.map((row) => row.id) }
            : selected
              ? { applicationIds: selected }
              : {}),
      },
    );
    const { title, receipt } = taskAnswerReceipt({
      result,
      details,
      draft: latest.current,
      text,
      scope,
      selected,
      reuseScope,
      always: Boolean(always),
      hadWorkbench: Boolean(workbench),
    });
    setAnswered(true);
    onResolved(id, title, receipt);
  }
  return { answer };
}

function taskAnswerReceipt({
  result,
  details,
  draft,
  text,
  scope,
  selected,
  reuseScope,
  always,
  hadWorkbench,
}: {
  result: AnswerReceipt["result"];
  details: NeedsYouDetails;
  draft: WorkbenchDraft;
  text: string;
  scope: "employer" | "listed" | "global" | "remember";
  selected: number[] | undefined;
  reuseScope: string;
  always: boolean;
  hadWorkbench: boolean;
}): { title: string; receipt: AnswerReceipt } {
  const { task, applications } = details;
  const roles = applications.filter(
    (row) => !selected || selected.includes(row.id),
  );
  const receipt = always ? eligibilityAlwaysToast(result.resolved) : null;
  const confirmation = isEligibilityConflictConfirmKey(task.key);
  const skipped = confirmation && text === ELIGIBILITY_CONFLICT_SKIP_ANSWER;
  const title =
    receipt?.title ??
    (confirmation
      ? skipped
        ? "Skipped this job."
        : "Confirmed for this job."
      : [
          `Answered ${plural(result.resolved, "item", "items")}.`,
          result.queued
            ? `${plural(result.queued, "application queued", "applications queued")}.`
            : "",
          result.rechecking
            ? `Scheduled ${plural(result.rechecking, "application", "applications")} for another check.`
            : "",
          result.leftOpen.length
            ? `This answer didn’t cover ${plural(result.leftOpen.length, "item", "items")}.`
            : "",
        ]
          .filter(Boolean)
          .join(" "));
  const destination = hadWorkbench
    ? draftDestination(draft, details)
    : scope === "listed" || selected
      ? `For ${plural(roles.length, "role", "roles")} only.`
      : `Saved for ${reuseScope}.`;

  return {
    title,
    receipt: {
      roles: skipped ? [] : roles,
      result,
      answered: { question: shortItem(task), value: text },
      description:
        receipt?.description ??
        [shortItem(task), destination].filter(Boolean).join(" · "),
    },
  };
}
