import { APPLICATION_NOT_ARCHIVED } from "../../../status/status";
import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";
import { EFFECTIVE_COUNTRY } from "../../cards/card-queries";
import type { createAnswerReuseTargets } from "./answer-reuse-targets";
import type { Journal } from "../../workbench/journal";
export function createAnswerRechecks(context: {
  sql: JobStore["sql"];
  linkedForRecheck: ReturnType<
    typeof createAnswerReuseTargets
  >["linkedForRecheck"];
}) {
  const { sql, linkedForRecheck } = context;

  // A shared task stays open with its original ID and draft. Only the
  // chosen links move to an answered copy, so all field readers see it.
  function answeredCopy(entry: Journal, source: Task, answer: string) {
    const id = Number(
      sql(`INSERT INTO needs_you
        (kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt,
         input, multiple, options_json, opened_at, ask_reason_json, fact_key,
         profile_target, same_as_task_id, resolved_at, answer, answer_scope)
      SELECT kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt,
         input, multiple, options_json, opened_at, ask_reason_json, fact_key,
         profile_target, same_as_task_id, ?, ?, 'employer'
      FROM needs_you WHERE id = ?`).run(Date.now(), answer, source.id)
        .lastInsertRowid,
    );
    entry.capture("needs_you", { id }, true);
    return id;
  }

  function recheck(entry: Journal | null, ids: Set<number>) {
    if (!ids.size) return 0;
    const list = JSON.stringify([...ids]);
    entry?.captureWhere(
      "applications",
      "id IN (SELECT value FROM json_each(?))",
      [list],
    );
    return Number(
      sql(`UPDATE applications SET answer_recheck_at = ?, answer_recheck_revision = NULL
      WHERE id IN (SELECT value FROM json_each(?)) AND state = 'needs_you'
        AND posting_closed = 0 AND disposition IS NULL AND submitted_at IS NULL`).run(
        Date.now(),
        list,
      ).changes,
    );
  }

  // A saved key can belong to a consolidated field or to a question the
  // model already linked to another format. Follow those links even after
  // the original question was resolved. Never broadcast a saved-answer edit
  // as a change to every applicant fact.
  function recheckLinked(
    entry: Journal | null,
    {
      keys,
      taskIds = [],
      siteOrigin = "",
      crossSiteExactKey = false,
    }: {
      keys: Iterable<{ answer_key: string; country: string }>;
      taskIds?: readonly number[];
      siteOrigin?: string;
      crossSiteExactKey?: boolean;
    },
  ) {
    const exactSiteOrigin = crossSiteExactKey ? "" : siteOrigin;
    const direct = sql(`WITH saved AS (
        SELECT json_extract(value,'$[0]') AS key, json_extract(value,'$[1]') AS country FROM json_each(?)
      )
      SELECT DISTINCT t.id, t.site_origin,
        EXISTS (
          SELECT 1 FROM application_needs_you n WHERE n.task_id = t.id
            AND COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin) = ?
        ) AS on_site
      FROM needs_you t
      JOIN saved s ON (${EFFECTIVE_COUNTRY}) = s.country
      WHERE t.kind = 'question' AND t.input <> 'file'
        AND COALESCE(t.answer_scope,'') <> 'employer'
        AND (? = '' OR ? = t.site_origin OR EXISTS (
          SELECT 1 FROM application_needs_you n WHERE n.task_id = t.id
            AND COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin) = ?
        ))
        AND (t.answer_key = s.key OR EXISTS (
          SELECT 1 FROM application_needs_you n WHERE n.task_id = t.id
            AND json_extract(n.question_context_json,'$.key') = s.key
        ))`).all(
      JSON.stringify([...keys].map((k) => [k.answer_key, k.country])),
      siteOrigin,
      exactSiteOrigin,
      exactSiteOrigin,
      exactSiteOrigin,
    ) as Array<{ id: number; site_origin: string; on_site: number }>;
    const directIds = direct.map((row) => row.id);
    const sameSiteDirectIds =
      siteOrigin && crossSiteExactKey
        ? direct
            .filter(
              (row) => row.site_origin === siteOrigin || row.on_site === 1,
            )
            .map((row) => row.id)
        : directIds;
    const seeds = [...taskIds, ...sameSiteDirectIds];
    // Record a pending recheck even during a draft or a park. claimNext holds
    // it until the person releases the work, including across a restart.
    const linkedIds = seeds.length
      ? linkedForRecheck(seeds).map((t) => t.id)
      : [];
    const exactIds = crossSiteExactKey ? directIds : [];
    const scopedIds = [
      ...taskIds,
      ...(crossSiteExactKey ? [] : directIds),
      ...linkedIds,
    ];
    if (!exactIds.length && !scopedIds.length) return 0;
    const rows =
      sql(`SELECT DISTINCT n.application_id FROM application_needs_you n
      JOIN needs_you t ON t.id = n.task_id
      JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
      WHERE t.resolved_at IS NULL AND t.kind = 'question' AND t.input <> 'file'
        AND ${APPLICATION_NOT_ARCHIVED} AND a.state = 'needs_you' AND COALESCE(t.answer_scope,'') <> 'employer'
        AND NOT EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id=t.id AND trim(d.answer)='')
        AND (
          n.task_id IN (SELECT value FROM json_each(?))
          OR (
            n.task_id IN (SELECT value FROM json_each(?))
            AND (? = '' OR ? = COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin))
          )
        )`).all(
        JSON.stringify(exactIds),
        JSON.stringify(scopedIds),
        siteOrigin,
        siteOrigin,
      ) as { application_id: number }[];
    return recheck(entry, new Set(rows.map((row) => row.application_id)));
  }
  return { answeredCopy, recheck, recheckLinked };
}
