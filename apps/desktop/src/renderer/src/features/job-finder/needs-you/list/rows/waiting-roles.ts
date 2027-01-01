import type {
  NeedsYouTriage,
  NeedsYouTriageItem,
  WaitingQuestion,
  WorkbenchDraft,
} from "@nestor/contracts";
import {
  isRoleAnswerDraft,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  reusableAnswerCountry,
} from "@nestor/contracts";
import type { AnswerRecipient } from "../../progress/answer-progress";

export type Field = {
  question: WaitingQuestion;
  linked: WaitingQuestion[];
  draft?: WorkbenchDraft;
  held: boolean;
  rememberCountry: string | null;
};

export type Role = AnswerRecipient & {
  location: string;
  fields: Field[];
  steps: NeedsYouTriageItem[];
};

export function waitingRoles(
  triage: NeedsYouTriage,
  questions: WaitingQuestion[],
) {
  const roles = new Map<number, Role>();
  function add(app: NeedsYouTriageItem["applications"][number]) {
    let row = roles.get(app.id);
    if (!row) {
      row = { ...app, fields: [], steps: [] };
      roles.set(row.id, row);
    }
    return row;
  }

  // A group lists the union of its employers. Only the live field links
  // identify which particular application asked each question.
  const drafts = new Map<number, WorkbenchDraft>();
  const linked = new Map<number, WaitingQuestion[]>();
  const portable = new Set<number>();
  for (const { lead, draft, taskIds, suggestedScope } of triage.answerOnce) {
    if (draft) drafts.set(lead.id, draft);
    if (suggestedScope === "global") {
      for (const id of taskIds) portable.add(id);
    }
  }
  for (const { task, draft } of triage.writeUpload)
    if (draft) drafts.set(task.id, draft);
  for (const question of questions) {
    let siblings = linked.get(question.taskId);
    if (!siblings) linked.set(question.taskId, (siblings = []));
    siblings.push(question);
    const draft = drafts.get(question.taskId);
    const mine = draft && isRoleAnswerDraft(draft, question);
    add({
      id: question.applicationId,
      jobId: question.jobId,
      title: question.title,
      company: question.company,
      location: question.location,
    }).fields.push({
      question,
      linked: siblings,
      held: question.hasDraft && !mine,
      rememberCountry: portable.has(question.taskId)
        ? reusableAnswerCountry(question)
        : null,
      ...(draft && (mine || !draft.answer.trim()) ? { draft } : {}),
    });
  }
  for (const item of [
    ...triage.onPage.flatMap((group) => group.items),
    ...triage.writeUpload.filter(
      ({ task }) =>
        task.input === "file" ||
        isStepHandoverPrompt(task.prompt) ||
        isUploadRepairPrompt(task.prompt),
    ),
    ...triage.parked,
  ]) {
    if (!item.closed)
      for (const app of item.applications) add(app).steps.push(item);
  }
  const open = (r: Role) => r.fields.length + r.steps.length;
  const unfinished = (r: Role) =>
    r.fields.some((field) => field.draft?.answer.trim());
  const actionable = (r: Role) =>
    r.fields.some((field) => !field.held) ||
    r.steps.some((s) => !s.task.parkedAt);
  return [...roles.values()].sort(
    (a, b) =>
      Number(unfinished(b)) - Number(unfinished(a)) ||
      Number(actionable(b)) - Number(actionable(a)) ||
      open(a) - open(b) ||
      a.company.localeCompare(b.company) ||
      a.id - b.id,
  );
}

/** Other waiting roles linked to one of this role's questions: an answer
 * here can continue them too when the person selects them. */
export function sharingRoles(role: Role): Set<number> {
  return new Set(
    role.fields.flatMap((field) =>
      field.linked
        .map((row) => row.applicationId)
        .filter((id) => id !== role.id),
    ),
  );
}

export type Flush = () => Promise<number>;
