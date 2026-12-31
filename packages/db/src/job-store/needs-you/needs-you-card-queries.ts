import {
  isEligibilityConflictConfirmKey,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  normalizeFormQuestionPrompt,
  type NeedsYouTask,
} from "@nestor/contracts";
import { groupAnswerCards } from "./needs-you-answer-cards";
import {
  APPLICATION_NOT_ARCHIVED,
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
} from "../status/status";
import type { JobStore } from "../shared/store";
import { effectiveTaskCountryScope, type Task } from "./needs-you-task";
import { namedEmployersInPrompt } from "./needs-you-employer-prompts";

import {
  STANDING_FACTS,
  type NeedsYouBulkDeps,
} from "./needs-you-bulk-context";

// A Workbench editor stores one draft for all of the questions it covers.
// All items can store just a "save for next time" preference. That is not
// text to overwrite when the person explicitly reviews a role-only answer.
export const DRAFTED_QUESTION_IDS = `WITH drafts AS (
  SELECT d.task_id, d.workbench_json FROM needs_you_drafts d
  JOIN needs_you lead ON lead.id=d.task_id
  WHERE lead.resolved_at IS NULL AND trim(d.answer)<>''
)
SELECT task_id AS id FROM drafts
UNION SELECT member.value AS id FROM drafts, json_each(drafts.workbench_json,'$.taskIds') member`;

// Automatic reuse also respects an editor opened to change only its scope.
export const SHARED_ANSWER_TARGET = `${NEEDS_YOU_ITEM_IS_OPEN_WORK} AND t.parked_at IS NULL AND t.id NOT IN (${DRAFTED_QUESTION_IDS})
  AND NOT EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id=t.id)`;

/** The country or job-conditional eligibility scope a question is asked for. */
export const EFFECTIVE_COUNTRY = `CASE
  WHEN json_valid(t.ask_reason_json)
    AND json_extract(t.ask_reason_json, '$.eligibilityContext.jobId') IS NOT NULL
    THEN 'elig:' || COALESCE(NULLIF(json_extract(t.ask_reason_json, '$.eligibilityContext.fingerprint'), ''), CAST(t.id AS TEXT))
  ELSE COALESCE(
    NULLIF(CASE WHEN json_valid(t.ask_reason_json)
      THEN json_extract(t.ask_reason_json, '$.eligibilityContext.country') END, ''),
    NULLIF(t.country, ''),
    CASE WHEN json_valid(t.ask_reason_json)
      AND json_extract(t.ask_reason_json, '$.eligibilityContext') IS NOT NULL
      THEN 'elig:' || COALESCE(NULLIF(json_extract(t.ask_reason_json, '$.eligibilityContext.fingerprint'), ''), CAST(t.id AS TEXT))
      ELSE '' END
  )
END`;

function effectiveCountryScope(task: Task, parsed: NeedsYouTask): string {
  return effectiveTaskCountryScope(task.country, parsed.askReason, task.id);
}

export interface Link {
  task_id: number;
  attempt: number;
  field_prompt: string | null;
  field_options: string | null;
  field_origin: string;
  field_country: string;
  field_reason: string | null;
  job_id: number;
  error: string | null;
  access_recheck: number | null;
  kind: string;
  application_id: number;
  state: string;
  posting_closed: number;
  disposition: string | null;
  submitted_at: number | null;
  hide_owner: string | null;
  /** 1 when a live application waits on the item through this link. */
  waits: number;
  company: string;
  title: string;
  location: string;
  field_key: string;
}

export function waitingApplications(links: readonly Link[]) {
  return [
    ...new Map(
      links.map(
        ({ application_id: id, job_id: jobId, company, title, location }) =>
          [id, { id, jobId, company, title, location }] as const,
      ),
    ).values(),
  ];
}

/** A posting that closed, or that the app hid as closed. */
export const isClosedPosting = (link: Link) =>
  link.posting_closed === 1 || link.hide_owner === "closed_listing";

/** A link through which a live application waits on its item (status.ts decides). */
export const waitsOnItem = (link: Pick<Link, "waits">) => link.waits === 1;

export function rankCompanies(links: readonly Link[]): string[] {
  const counts = new Map<string, number>();
  for (const link of links) {
    const company = link.company.trim();
    if (company) counts.set(company, (counts.get(company) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([company]) => company);
}

/** The per-application items: a form's own button, a refused upload, or a one-time eligibility confirmation. */
const perApplicationPrompt = (prompt: string) =>
  isStepHandoverPrompt(prompt) || isUploadRepairPrompt(prompt);

export const perApplicationTask = (task: Pick<Task, "prompt" | "answer_key">) =>
  perApplicationPrompt(task.prompt) ||
  isEligibilityConflictConfirmKey(task.answer_key);

export function taskLinkedCompanies(
  store: Pick<JobStore, "sql">,
  taskIds?: readonly number[],
): Map<number, string[]> {
  const rows = store
    .sql(
      `SELECT DISTINCT n.task_id, j.company
       FROM application_needs_you n
       JOIN applications a ON a.id = n.application_id
       JOIN jobs j ON j.id = a.job_id
       JOIN needs_you t ON t.id = n.task_id
       WHERE t.resolved_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
         ${taskIds ? "AND n.task_id IN (SELECT value FROM json_each(?))" : ""}
       ORDER BY n.task_id, a.id`,
    )
    .all(...(taskIds ? [JSON.stringify(taskIds)] : [])) as Array<{
    task_id: number;
    company: string;
  }>;
  const byTask = new Map<number, string[]>();
  for (const row of rows) {
    const company = row.company.trim();
    if (!company) continue;
    const list = byTask.get(row.task_id) ?? [];
    if (!list.includes(company)) list.push(company);
    byTask.set(row.task_id, list);
  }
  return byTask;
}

export function isSharedQuestion(task: Task): boolean {
  return (
    task.kind === "question" &&
    task.source_id == null &&
    task.input !== "file" &&
    task.answer_scope !== "employer" &&
    !perApplicationTask(task)
  );
}

// An explicit link invites another look at the fact. It does not establish
// that the two forms asked the person the same question on the same terms.
export function answerGroupKey(
  task: Task,
  deps: Pick<NeedsYouBulkDeps, "toTask" | "inputOf">,
  companiesByTask: ReadonlyMap<number, readonly string[]>,
): string {
  const named = namedEmployersInPrompt(
    task.prompt,
    companiesByTask.get(task.id) ?? [],
  );
  const identity = task.fact_key
    ? ["fact", task.fact_key]
    : task.profile_target && task.profile_target !== STANDING_FACTS
      ? ["profile", task.profile_target]
      : ["prompt", normalizeFormQuestionPrompt(task.prompt)];
  return JSON.stringify([
    effectiveCountryScope(task, deps.toTask(task)),
    [...named.keys].sort(),
    deps.inputOf(task),
    identity,
  ]);
}

/**
 * The Workbench's answer cards over the open items. Reusable questions join
 * when they share the same canonical group key (country, employer-prompt
 * isolation, control input type, and `fact_key` / `profile_target` /
 * normalized prompt). Choice lists may differ within the same `choice` input:
 * an answer resolves each member whose own options include it, and a member
 * whose options do not stays open for its form's model. A question the asking
 * model linked with `same_as_task_id` (the same fact in another format), or
 * one sharing a `fact_key` in another control, is shown on the card of the
 * question it names, within the same country and employer-prompt scope, so
 * the person answers the fact once. The asking models write their fact keys
 * separately, so an explicit link joins the card even when the two keys
 * differ; a shared `fact_key` without a link joins only the same key. Each
 * form keeps its own wording
 * and choices; a member joined only by such a link is never filled with that
 * answer but wakes for its own model to recheck. Every other item is a card
 * of its own.
 * `open` holds the reusable question ids; `cards` may include parked members.
 */
export function answerCards(
  tasks: readonly Task[],
  /** A non-empty draft answer: the person is editing this question. */
  hasDraft: (id: number) => boolean,
  deps: Pick<NeedsYouBulkDeps, "toTask" | "inputOf">,
  companiesByTask: ReadonlyMap<number, readonly string[]>,
) {
  const reusable = tasks.filter(isSharedQuestion);
  return groupAnswerCards(reusable, hasDraft, (task) =>
    answerGroupKey(task, deps, companiesByTask),
  );
}
