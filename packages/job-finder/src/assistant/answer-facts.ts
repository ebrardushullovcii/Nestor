import type { SavedFormAnswersPage, WaitingQuestion } from "@nestor/contracts";
import { RESULT_DATA_LIMIT_CHARS, type AssistantHandleStore } from "./tool-kit";

// Preserve each site's exact wording. The same task can have different questions,
// choices, restrictions and reasons for asking on different applications.
export function waitingQuestionGroups(rows: WaitingQuestion[]) {
  type Role = Pick<
    WaitingQuestion,
    "applicationId" | "jobId" | "company" | "title" | "location" | "attempt"
  >;
  const groups = new Map<
    string,
    ReturnType<typeof question> & { roles: Role[] }
  >();
  function question({
    taskId,
    openedAt,
    prompt,
    fieldPrompts,
    input,
    options,
    scope,
    askReason,
    hasDraft,
  }: WaitingQuestion) {
    const otherPrompts = fieldPrompts.filter((field) => field !== prompt);
    return {
      taskId,
      openedAt,
      prompt,
      input,
      scope,
      hasDraft,
      ...(otherPrompts.length ? { otherPrompts } : {}),
      ...(options.length ? { options } : {}),
      ...(askReason ? { askReason } : {}),
    };
  }
  for (const row of rows) {
    const fields = question(row);
    const key = JSON.stringify(fields);
    let group = groups.get(key);
    if (!group) {
      group = { ...fields, roles: [] };
      groups.set(key, group);
    }
    const { applicationId, jobId, company, title, location, attempt } = row;
    group.roles.push({
      applicationId,
      jobId,
      company,
      title,
      location,
      attempt,
    });
  }
  return [...groups.values()];
}

// Let the model read any remaining pages together, in whole records. The
// generic result store still handles a single exceptionally long statement.
function presentRows<T>(
  label: string,
  rows: T[],
  handles: AssistantHandleStore,
  pageChars = RESULT_DATA_LIMIT_CHARS,
) {
  const pages: T[][] = [];
  let size = 0;
  for (const row of rows) {
    const chars = JSON.stringify(row).length + 1;
    if (!pages.length || size + chars > pageChars - 500) {
      pages.push([]);
      size = 0;
    }
    pages.at(-1)!.push(row);
    size += chars;
  }
  const [first = [], ...rest] = pages;
  if (!rest.length) return { rows: first };
  const { handle, total } = handles.put(label, rest);
  return {
    rows: first,
    nextRead: { handle, cursor: 0, limit: 1 },
    remainingPages: total,
    instructions:
      "Use read_result with nextRead. Each cursor from 0 to remainingPages minus 1 gives a complete page.",
  };
}

export function waitingQuestionFacts(
  rows: WaitingQuestion[],
  handles: AssistantHandleStore,
  pageChars?: number,
) {
  const groups = waitingQuestionGroups(rows);
  const tasks = new Set(rows.map((row) => row.taskId)).size;
  const pages = presentRows(
    "Remaining waiting questions and roles",
    groups,
    handles,
    pageChars,
  );
  return {
    summary: `Found ${tasks} tasks with ${rows.length} waiting question and role pairs. ${pages.rows.length} of ${groups.length} distinct variants shown. Each exact question applies to its listed roles. Existing drafts stay in their editors.`,
    data: pages,
  };
}

export function savedAnswerFacts(
  page: SavedFormAnswersPage,
  handles: AssistantHandleStore,
  pageChars?: number,
) {
  const { rows, ...counts } = page;
  return {
    summary: `Read ${rows.length} saved answer records. Check needsConfirmation, scope and dates. For the full text, choices and sources use get_form_answer with the id.`,
    data: {
      ...counts,
      ...presentRows(
        "Remaining saved answer records on this page",
        rows,
        handles,
        pageChars,
      ),
    },
  };
}
