import { type WaitingQuestion } from "@nestor/contracts";
import {
  APPLICATION_NOT_ARCHIVED,
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  liveApplicationWaitsOnItem,
} from "../status/status";
import type { JobStore } from "../shared/store";
import type { Task } from "./needs-you-task";
import { sanitizePromptForCompanies } from "./needs-you-employer-prompts";
import {
  DRAFTED_QUESTION_IDS,
  type Link,
  waitsOnItem,
  perApplicationTask,
  taskLinkedCompanies,
} from "./needs-you-card-queries";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";

export function createWorkbenchLinks(context: {
  sql: JobStore["sql"];
  store: JobStore;
  deps: NeedsYouBulkDeps;
}) {
  const { sql, store, deps } = context;

  const openTasks = () =>
    sql(`SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url,
        w.company AS waiting_company, w.title AS waiting_title,
        (SELECT count(DISTINCT a.id) FROM application_needs_you n
          JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = t.id AND ${liveApplicationWaitsOnItem("t")}) AS waiting_count
      FROM needs_you t LEFT JOIN source_needs_you sn ON sn.task_id = t.id
      LEFT JOIN job_sites s ON s.id = sn.source_id
      LEFT JOIN jobs w ON w.id = (SELECT a.job_id FROM application_needs_you n
        JOIN applications a ON a.id = n.application_id
        WHERE n.task_id = t.id AND ${liveApplicationWaitsOnItem("t")}
        ORDER BY a.id LIMIT 1)
      WHERE t.resolved_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} ORDER BY t.id`).all() as Task[];
  /** Each open item's applications in their current attempt. */
  const openLinks = (taskIds?: number[], withQuestions = false) =>
    sql(`SELECT n.task_id, t.kind, a.id AS application_id, a.job_id, a.error, a.state, a.posting_closed, d.access_recheck,
        ${liveApplicationWaitsOnItem("t")} AS waits,
        n.attempt, ${
          withQuestions
            ? `
        json_extract(n.question_context_json,'$.prompt') AS field_prompt,
        json_extract(n.question_context_json,'$.options') AS field_options,
        COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin) AS field_origin,
        COALESCE(json_extract(n.question_context_json,'$.country'), t.country) AS field_country,
        CASE WHEN json_type(n.question_context_json,'$.askReasonJson') IS NULL THEN t.ask_reason_json
          ELSE json_extract(n.question_context_json,'$.askReasonJson') END AS field_reason,`
            : ""
        }
        a.disposition, a.submitted_at, j.hide_owner, j.company, j.title, j.location, n.field_key
      FROM application_needs_you n
      JOIN needs_you t ON t.id = n.task_id
      JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
      LEFT JOIN application_details d ON d.application_id=a.id AND d.attempt=a.attempt
      JOIN jobs j ON j.id = a.job_id
      WHERE t.resolved_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
      ${taskIds ? "AND n.task_id IN (SELECT value FROM json_each(?))" : ""}
      ORDER BY n.task_id, a.id, n.field_key`).all(
      ...(taskIds ? [JSON.stringify(taskIds)] : []),
    ) as unknown as Link[];

  function waitingQuestions(taskIds?: number[]): WaitingQuestion[] {
    const drafts = new Set(
      sql(DRAFTED_QUESTION_IDS)
        .all()
        .map((row) => Number(row.id)),
    );
    const tasks = new Map<number, Task>();
    const selected = taskIds && new Set(taskIds);
    for (const row of sql(
      "SELECT * FROM needs_you WHERE kind='question' AND resolved_at IS NULL AND parked_at IS NULL AND input<>'file'",
    ).all() as Task[]) {
      if (selected && !selected.has(row.id)) continue;
      if (perApplicationTask(row)) continue;
      tasks.set(row.id, row);
    }
    if (!tasks.size) return [];
    const companiesByTask = taskLinkedCompanies(store, [...tasks.keys()]);
    const rows: WaitingQuestion[] = [];
    for (const link of openLinks([...tasks.keys()], true)) {
      if (!waitsOnItem(link)) continue;
      const source = tasks.get(link.task_id)!;
      const rawPrompt = link.field_prompt ?? source.prompt;
      const prompt = sanitizePromptForCompanies(
        rawPrompt,
        companiesByTask.get(source.id) ?? [],
        [link.company],
      );
      const last = rows.at(-1);
      if (
        last?.taskId === source.id &&
        last.applicationId === link.application_id
      ) {
        if (!last.fieldPrompts.includes(prompt)) last.fieldPrompts.push(prompt);
        continue;
      }
      const task = deps.toTask({
        ...source,
        prompt,
        site_origin: link.field_origin,
        country: link.field_country,
        ask_reason_json: link.field_reason,
      });
      rows.push({
        taskId: task.id,
        openedAt: task.openedAt,
        applicationId: link.application_id,
        attempt: link.attempt,
        jobId: link.job_id,
        company: link.company,
        title: link.title,
        location: link.location,
        prompt: task.prompt,
        fieldPrompts: [prompt],
        input: task.input,
        options: task.options,
        scope: task.scope,
        ...(task.askReason ? { askReason: task.askReason } : {}),
        hasDraft: drafts.has(task.id),
      });
    }
    return rows;
  }
  return { openTasks, openLinks, waitingQuestions };
}
