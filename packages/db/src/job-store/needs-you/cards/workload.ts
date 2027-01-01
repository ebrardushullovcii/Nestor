import {
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  liveApplicationWaitsOnItem,
} from "../../status/status";
import type { JobStore } from "../../shared/store";
import { inputOf, toTask, type Task } from "./task";
import { type ChoiceLink, relatedChoices } from "../questions/related-choices";
import { taskLinkedCompanies, answerCards } from "./card-queries";
import { countApplicationActions } from "../../status/application-status-reads";
import { readSiteProfileSteps } from "../../job-sites/profiles/site-profile-steps";

/**
 * What Needs you holds, counted once for the badge, the Workbench, Home and
 * the Assistant, each number named by what it counts:
 *
 * - `cards`: what the Workbench shows, without building the cards. One per
 *   answer card (however many items it covers), page step and employer
 *   item, parked items left out. Raw items are still counted by kind.
 * - `blocked`: the distinct live applications those cards hold up. One
 *   question holding up five applications is one card and five here.
 * - `applicationActions`: filled forms to send and sends to check.
 * - `siteSetupSteps`: steps finished job site setups left for the person.
 * - `total`: cards + applicationActions + siteSetupSteps.
 */
export function readNeedsYouWorkload(
  store: JobStore,
  actions: { ready: number; unconfirmed: number } = countApplicationActions(
    store.sql,
  ),
): {
  cards: number;
  questionCards: number;
  blocked: number;
  applicationActions: number;
  siteSetupSteps: number;
  total: number;
} {
  const { sql } = store;
  const applicationActions = actions.ready + actions.unconfirmed;
  const siteSetupSteps = readSiteProfileSteps(store).length;
  const totals = (cards: number, questionCards: number, blocked: number) => ({
    cards,
    questionCards,
    blocked,
    applicationActions,
    siteSetupSteps,
    total: cards + applicationActions + siteSetupSteps,
  });
  const tasks = sql(`SELECT t.*, s.id AS source_id FROM needs_you t
      LEFT JOIN source_needs_you sn ON sn.task_id = t.id
      LEFT JOIN job_sites s ON s.id = sn.source_id
      WHERE t.resolved_at IS NULL AND ${NEEDS_YOU_ITEM_IS_OPEN_WORK} ORDER BY t.id`).all() as Task[];
  if (!tasks.length) return totals(0, 0, 0);
  const drafted = new Set(
    (
      sql(`SELECT d.task_id, d.answer FROM needs_you_drafts d
        JOIN needs_you t ON t.id=d.task_id
        WHERE t.resolved_at IS NULL AND t.kind='question'`).all() as {
        task_id: number;
        answer: string;
      }[]
    )
      .filter((row) => row.answer.trim())
      .map((row) => Number(row.task_id)),
  );
  const companiesByTask = taskLinkedCompanies(store);
  const { open, cards: groups } = answerCards(
    tasks,
    (id) => drafted.has(id),
    { toTask, inputOf },
    companiesByTask,
  );
  let cards = 0;
  let questionCards = 0;
  for (const members of groups)
    if (members.some((m) => !m.parked_at)) {
      cards++;
      questionCards++;
    }
  for (const task of tasks) {
    if (open.has(task.id) || task.parked_at) continue;
    cards++;
    // A handoff to the person's own browser finishes a page, not a question.
    if (task.kind === "question" && !task.blocked_url) questionCards++;
  }
  const live = sql(`SELECT n.application_id, n.task_id, n.field_key, j.company,
          COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin) AS field_origin,
          COALESCE(json_extract(n.question_context_json,'$.country'), t.country) AS field_country,
          json_extract(n.question_context_json,'$.options') AS field_options,
          t.kind
        FROM application_needs_you n
        JOIN needs_you t ON t.id = n.task_id
        JOIN applications a ON a.id = n.application_id
        JOIN jobs j ON j.id = a.job_id
        WHERE t.parked_at IS NULL AND ${liveApplicationWaitsOnItem("t")}`).all() as ChoiceLink[];
  const blocked = new Set(live.map((link) => link.application_id)).size;
  const candidates = tasks.filter(
    (t) =>
      t.kind === "question" &&
      t.answer_scope === "employer" &&
      !t.parked_at &&
      t.source_id == null,
  );
  for (const group of relatedChoices(store, candidates, live, (id) =>
    drafted.has(id),
  )) {
    if (!group.sharedCard) continue;
    cards -= group.taskIds.length - 1;
    questionCards -= group.taskIds.length - 1;
  }
  return totals(cards, questionCards, blocked);
}
