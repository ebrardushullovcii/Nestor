import { sanitizeReopenUrl } from "@nestor/core/run-trace";
import type { JobStore } from "../shared/store";
import type { Task } from "./needs-you-task";

export const applicationAccessKey = (id: number, field: string) =>
  `application-access:${id}:${field}`;

/** Recover posting-specific instructions from the saved run on older site cards. */
export function splitLegacyApplicationAccess(store: JobStore): void {
  const { sql } = store;
  store.transaction(() => {
    const links = sql(`SELECT t.*, n.application_id, n.field_key,
        json_extract(d.execution_json, '$.blocker.code') AS blocker_code,
        json_extract(d.execution_json, '$.blocker.userActionKind') AS action_kind,
        json_extract(d.execution_json, '$.blocker.detail') AS instructions
      FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
      JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      LEFT JOIN application_details d ON d.application_id=a.id
      WHERE t.resolved_at IS NULL AND t.kind<>'question' AND t.blocked_url IS NULL
        AND t.answer_key='access:' || t.site_origin AND n.field_key='site_access'
        AND a.state IN ('needs_you','failed','queued','running')`).all() as (Task & {
      application_id: number;
      field_key: string;
      blocker_code: string | null;
      action_kind: string | null;
      instructions: string | null;
    })[];
    for (const row of links) {
      const kind =
        row.action_kind === "captcha"
          ? "captcha"
          : row.blocker_code === "site_login_required"
            ? "sign_in"
            : row.kind;
      const prompt =
        row.instructions ?? "Open this application to continue on the website.";
      const created = sql(`INSERT INTO needs_you
        (kind,answer_key,country,site_origin,prompt,input,options_json,opened_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(
        kind,
        applicationAccessKey(row.application_id, row.field_key),
        row.country,
        row.site_origin,
        prompt,
        row.input,
        row.options_json,
        row.opened_at,
      );
      sql(`UPDATE application_needs_you SET task_id=?
        WHERE application_id=? AND field_key=?`).run(
        created.lastInsertRowid,
        row.application_id,
        row.field_key,
      );
      sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a
          ON a.id=n.application_id AND a.attempt=n.attempt
          WHERE n.task_id=? AND a.state IN ('needs_you','failed','queued','running'))`).run(
        Date.now(),
        row.id,
        row.id,
      );
    }

    // Old own-browser cards only had blocked_url. Earlier in-app cards (and
    // split site cards above) may have neither address. Recover only from
    // this task's current posting, never from a sibling on the same host.
    const missing = sql(`SELECT t.id, t.blocked_url, t.site_origin,
        json_extract(d.review_json, '$.pageUrl') AS form_url,
        j.apply_url, j.url
      FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
      JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      JOIN jobs j ON j.id=a.job_id
      LEFT JOIN application_details d ON d.application_id=a.id AND d.attempt=a.attempt
      WHERE t.resolved_at IS NULL AND t.kind='captcha' AND t.page_url IS NULL
      GROUP BY t.id HAVING count(DISTINCT a.id)=1`).all() as Array<{
      id: number;
      blocked_url: string | null;
      site_origin: string;
      form_url: string | null;
      apply_url: string | null;
      url: string;
    }>;
    for (const row of missing) {
      const form = sanitizeReopenUrl(row.form_url);
      const parsed = URL.parse(form ?? "");
      const apply = sanitizeReopenUrl(row.apply_url);
      const pageUrl =
        sanitizeReopenUrl(row.blocked_url) ??
        (URL.parse(apply ?? "")?.origin === row.site_origin ? apply : null) ??
        (parsed?.origin === row.site_origin &&
        (parsed.pathname !== "/" || parsed.search)
          ? form
          : null) ??
        apply ??
        sanitizeReopenUrl(row.url);
      if (pageUrl)
        sql(`UPDATE needs_you SET page_url=?,
          blocked_url=CASE WHEN blocked_url IS NOT NULL THEN ? END WHERE id=?`).run(
          pageUrl,
          pageUrl,
          row.id,
        );
    }
  });
}
