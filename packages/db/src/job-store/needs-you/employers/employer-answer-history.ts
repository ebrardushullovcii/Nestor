import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type EmployerAnswerUse,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import {
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  KEPT_EMPLOYER_ANSWER,
  employerAnswerSourceId,
  linkedAnswerSourceId,
} from "./employer-answer-edits";
import { normalizeEmployerKey } from "./employer-needs-you";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import type { Task } from "../cards/task";
import { type NeedsYouBulkDeps } from "../workbench/workbench-context";

function readEmployerAnswerRoles(
  sql: JobStore["sql"],
  taskIds: readonly number[],
) {
  return sql(`SELECT DISTINCT n.task_id, n.field_key, a.id AS application_id, a.job_id,
        a.state, a.submitted_at, j.title, j.company
      FROM application_needs_you n JOIN applications a ON a.id = n.application_id
      JOIN jobs j ON j.id = a.job_id
      WHERE n.task_id IN (SELECT value FROM json_each(?))
      ORDER BY n.task_id, a.id`).all(JSON.stringify(taskIds)) as Array<{
    task_id: number;
    field_key: string;
    application_id: number;
    job_id: number;
    state: string;
    submitted_at: number | null;
    title: string;
    company: string;
  }>;
}

/**
 * Form record entries (the latest run's review card for each application)
 * whose source is one of these IDs: what Apply entered from the answer.
 * Only entries the run named this way count; nothing is matched by
 * wording.
 */
function readRecordedUses(sql: JobStore["sql"], sourceIds: readonly string[]) {
  if (!sourceIds.length) return [];
  // Older reviews can cite an ID in the list of sources even when the
  // primary source is chosen.cN. Only a whole ID is a reference.
  // Materialize the fields once so both citation paths share one review scan.
  return sql(`WITH fields AS MATERIALIZED (
        SELECT d.application_id, x.value AS field
        FROM application_details d, json_each(d.review_json, '$.answers') x
        WHERE d.review_json IS NOT NULL AND
          (d.review_json LIKE '%"employerAnswer.%' OR d.review_json LIKE '%"answerLibrary.%')
      ), citations AS (
        SELECT application_id, field, json_extract(field, '$.sourceId') AS source_id
        FROM fields
        UNION ALL
        SELECT f.application_id, f.field, g.value
        FROM fields f, json_each(f.field, '$.groundedIn') g
        WHERE g.type = 'text' AND json_type(f.field, '$.groundedIn') = 'array'
      )
      SELECT c.application_id, a.job_id, a.state, a.submitted_at,
        j.title, j.company, c.source_id, json_extract(c.field, '$.answer') AS answer
      FROM citations c
      JOIN applications a ON a.id = c.application_id
      JOIN jobs j ON j.id = a.job_id
      WHERE c.source_id IN (SELECT value FROM json_each(?))
      ORDER BY COALESCE(a.submitted_at, a.updated_at), a.id`).all(
    JSON.stringify(sourceIds),
  ) as Array<{
    application_id: number;
    job_id: number;
    state: string;
    submitted_at: number | null;
    title: string;
    company: string;
    source_id: string;
    answer: string;
  }>;
}

export function createEmployerAnswerHistory(context: {
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
}) {
  const { sql, deps } = context;

  const employerAnswerRoles = (taskIds: readonly number[]) =>
    readEmployerAnswerRoles(sql, taskIds);

  function employerAnswers(
    input: NeedsYouTriageCommandInput<"list_employer_answers">,
  ): NeedsYouTriageCommandOutput<"list_employer_answers"> {
    const { text, employer: employerFilter } =
      NEEDS_YOU_TRIAGE_COMMANDS.list_employer_answers.input.parse(input);
    const tasks =
      sql(`SELECT t.*, e.answer AS edit_answer, e.updated_at AS edited_at,
        ${EFFECTIVE_EMPLOYER_SCOPE} AS kept
      FROM needs_you t ${EMPLOYER_ANSWER_EDIT_JOIN}
      WHERE ${KEPT_EMPLOYER_ANSWER}
      ORDER BY t.resolved_at DESC, t.id DESC`).all() as Array<
        Task & {
          answer: string;
          resolved_at: number;
          edit_answer: string | null;
          edited_at: number | null;
          kept: "employer" | "role" | "withdrawn";
        }
      >;
    const ids = tasks.map((task) => task.id);
    const roles = new Map<number, ReturnType<typeof employerAnswerRoles>>();
    const linked = employerAnswerRoles(ids);
    for (const role of linked)
      roles.set(role.task_id, [...(roles.get(role.task_id) ?? []), role]);
    // Each role's own answered field, and this answer offered elsewhere.
    const uses = readRecordedUses(sql, [
      ...ids.map(employerAnswerSourceId),
      ...linked.map((role) =>
        linkedAnswerSourceId(role.application_id, role.field_key),
      ),
    ]);
    const changes = new Map<
      number,
      Array<{ at: number; answer: string; use: EmployerAnswerUse }>
    >();
    for (const change of sql(`SELECT task_id, at, answer, use FROM employer_answer_history
        WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(
      JSON.stringify(ids),
    ) as Array<{
      task_id: number;
      at: number;
      answer: string;
      use: EmployerAnswerUse;
    }>)
      changes.set(change.task_id, [
        ...(changes.get(change.task_id) ?? []),
        change,
      ]);
    const sentAt = (role: { state: string; submitted_at: number | null }) =>
      role.state === "submitted" && role.submitted_at !== null
        ? toIso(role.submitted_at)
        : null;
    const needle = text.toLowerCase();
    const only = employerFilter ? normalizeEmployerKey(employerFilter) : null;
    const rows = tasks.flatMap((task) => {
      const given = roles.get(task.id) ?? [];
      const employer = given[0]?.company ?? "";
      if (only && normalizeEmployerKey(employer) !== only) return [];
      const parsed = deps.toTask(task);
      const givenIds = new Set(given.map((role) => role.application_id));
      const recorded = (applicationId: number, fieldKey: string) =>
        uses.find(
          (use) =>
            use.application_id === applicationId &&
            (use.source_id === linkedAnswerSourceId(applicationId, fieldKey) ||
              use.source_id === employerAnswerSourceId(task.id)),
        )?.answer ?? null;
      const later = new Map<number, (typeof uses)[number]>();
      for (const use of uses)
        if (
          use.source_id === employerAnswerSourceId(task.id) &&
          !givenIds.has(use.application_id)
        )
          later.set(use.application_id, use);
      const row = {
        taskId: task.id,
        employer,
        roles: given.map((role) => ({
          applicationId: role.application_id,
          jobId: role.job_id,
          title: role.title,
          sentAt: sentAt(role),
          recordedAnswer: recorded(role.application_id, role.field_key),
        })),
        laterRoles: [...later.values()].map((use) => ({
          applicationId: use.application_id,
          jobId: use.job_id,
          title: use.title,
          company: use.company,
          answer: use.answer,
          sentAt: sentAt(use),
        })),
        changes: (changes.get(task.id) ?? []).map((change) => ({
          at: toIso(change.at),
          answer: change.answer,
          use: change.use,
        })),
        prompt: task.prompt,
        input: parsed.input,
        options: parsed.options,
        siteOrigin: task.site_origin,
        country: task.country,
        answer: task.edit_answer ?? task.answer,
        originalAnswer: task.answer,
        answeredAt: toIso(task.resolved_at),
        use: task.kept,
        originalUse: task.question_employer_key ? "employer" : "role",
        editedAt: task.edited_at === null ? null : toIso(task.edited_at),
      } as const;
      return !needle ||
        [row.employer, row.prompt, row.answer, row.originalAnswer]
          .concat(row.roles.map((role) => role.title))
          .concat(row.laterRoles.map((role) => role.title))
          .some((value) => value.toLowerCase().includes(needle))
        ? [row]
        : [];
    });
    return { rows };
  }
  return { employerAnswerRoles, employerAnswers };
}
