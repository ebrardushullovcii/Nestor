import { NeedsYouCountsSchema, type NeedsYouCounts } from "@nestor/contracts";
import {
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  KEPT_EMPLOYER_ANSWER,
} from "../employers/employer-answer-edits";
import { NEEDS_YOU_ITEM_IS_OPEN_WORK } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { type Task } from "./task";
import { readNeedsYouWorkload } from "./workload";
import { readSiteProfileSteps } from "../../job-sites/profiles/site-profile-steps";

export function createTaskReads(context: {
  sql: JobStore["sql"];
  store: JobStore;
}) {
  const { sql, store } = context;

  const get = (id: number) =>
    sql(`SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url
      FROM needs_you t LEFT JOIN source_needs_you n ON n.task_id = t.id
      LEFT JOIN job_sites s ON s.id = n.source_id WHERE t.id = ?`).get(id) as
      | Task
      | undefined;

  const counts = (): NeedsYouCounts => {
    const value: NeedsYouCounts = {
      question: 0,
      sign_in: 0,
      captcha: 0,
      mfa: 0,
      other: 0,
      saved: 0,
    };
    for (const row of sql(
      `SELECT kind, n FROM needs_you_counts WHERE kind = 'saved'
       UNION ALL SELECT t.kind, COUNT(*) AS n FROM needs_you t
       WHERE t.resolved_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} GROUP BY t.kind`,
    ).all() as Array<{
      kind: Exclude<keyof NeedsYouCounts, "siteProfileSteps">;
      n: number;
    }>)
      value[row.kind] = row.n;
    const { parked } = sql(
      `SELECT COUNT(*) AS parked FROM needs_you t
       WHERE resolved_at IS NULL AND parked_at IS NOT NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK}`,
    ).get() as { parked: number };
    // The Workbench's own units, read once: its cards, the applications they
    // hold up, and the filled forms and unconfirmed sends beside them.
    const workload = readNeedsYouWorkload(store);
    if (parked) value.parked = parked;
    if (workload.applicationActions)
      value.applicationActions = workload.applicationActions;
    // A withdrawn answer is kept as a record but no form uses it.
    const { kept, withdrawn } = sql(
      `SELECT COUNT(*) FILTER (WHERE ${EFFECTIVE_EMPLOYER_SCOPE} <> 'withdrawn') AS kept,
         COUNT(*) FILTER (WHERE ${EFFECTIVE_EMPLOYER_SCOPE} = 'withdrawn') AS withdrawn
       FROM needs_you t ${EMPLOYER_ANSWER_EDIT_JOIN} WHERE ${KEPT_EMPLOYER_ANSWER}`,
    ).get() as { kept: number; withdrawn: number };
    if (kept) value.employerAnswers = kept;
    if (withdrawn) value.withdrawnEmployerAnswers = withdrawn;
    const siteProfileSteps = readSiteProfileSteps(store);
    if (siteProfileSteps.length) value.siteProfileSteps = siteProfileSteps;
    value.cards = workload.cards;
    value.blocked = workload.blocked;
    return NeedsYouCountsSchema.parse(value);
  };
  return { get, counts };
}
