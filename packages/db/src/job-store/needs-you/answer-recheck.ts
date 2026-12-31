/**
 * When a waiting form reads the person's facts again. A change of facts
 * (Profile, Saved answers, an answer in Needs you, applying permissions) is
 * recorded as a new revision; the in-app model then reviews what changed,
 * with every current fact, against each waiting form's open questions and
 * names the forms the change helps. Only those reopen. No code judges that
 * two questions or two employers match, or that a change cannot help.
 *
 * Every fragment below reads only the links of the application's current
 * attempt (`n.attempt=a.attempt`): an earlier attempt's unresolved link is
 * history, never a reason to hold or skip the current form.
 */
import { ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX } from "@nestor/contracts";

import { HAS_APPLY_READY_RESUME } from "../status/shortlist-status";
import type { JobStore } from "../shared/store";
import {
  type Facts,
  currentRevision,
  readFacts,
  ensureFactsSnapshot,
  type FactChange,
  readFactsSnapshot,
  diffSnapshot,
} from "./answer-facts-snapshot";

// A background facts refresh replaces the application's whole set of questions.
// Leave its revision pending while the person has set a step aside or is editing
// an answer. A grouped draft lives on one question but can cover several roles.
export const HAS_PENDING_PERSONAL_WORK = `EXISTS (
  SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
  LEFT JOIN needs_you_drafts d ON d.task_id=t.id
  WHERE n.application_id=a.id AND n.attempt=a.attempt
    AND t.resolved_at IS NULL AND (
    t.parked_at IS NOT NULL OR length(trim(d.answer))>0
    OR n.task_id IN (
      SELECT task.value FROM needs_you_drafts g JOIN needs_you lead ON lead.id=g.task_id,
        json_each(g.workbench_json,'$.taskIds') task
      WHERE lead.resolved_at IS NULL AND length(trim(g.answer))>0
    )
  )
)`;

// This is a literal, case-sensitive key prefix. LIKE would treat each
// underscore in the key as a wildcard, hiding unrelated questions.
const ELIGIBILITY_CONFIRM = `t.answer_key GLOB '${ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX}*'`;
export const NOT_ELIGIBILITY_CONFLICT_CONFIRM = `NOT (${ELIGIBILITY_CONFIRM})`;

export const HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM = `EXISTS (
  SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
  WHERE n.application_id=a.id AND n.attempt=a.attempt
    AND t.kind='question' AND t.resolved_at IS NULL
    AND ${ELIGIBILITY_CONFIRM}
)`;

export const HAS_OPEN_ACCESS_HANDOFF = `EXISTS (
  SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
  WHERE n.application_id=a.id AND n.attempt=a.attempt
    AND t.kind<>'question' AND t.resolved_at IS NULL
)`;

// A form waits on a fact while one of its current text or choice questions
// is open. Another open question beside it (a file to upload, a fact only the
// person has) never holds it back: a change that answers one question lets
// Apply fill that one, and the rest stay with the person.
const WAITING_ON_A_FACT = `a.state='needs_you' AND a.posting_closed=0
  AND a.disposition IS NULL AND a.submitted_at IS NULL
  AND NOT ${HAS_OPEN_ELIGIBILITY_CONFLICT_CONFIRM}
  AND NOT ${HAS_OPEN_ACCESS_HANDOFF}
  AND EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
    WHERE n.application_id=a.id AND n.attempt=a.attempt
      AND t.kind='question' AND t.input<>'file'
      AND t.resolved_at IS NULL AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})`;

/**
 * Application `a` (joined to job `j`) waits on a question and will read its
 * facts again: an answer linked to it arrived, or the model named it after a
 * change of facts. The queue claims it once the person's edits settle.
 */
const DUE_FOR_FACTS_RECHECK = `${WAITING_ON_A_FACT}
  AND a.answer_recheck_at IS NOT NULL
  AND NOT ${HAS_PENDING_PERSONAL_WORK}
  AND ${HAS_APPLY_READY_RESUME}`;

/** Records that the person's facts changed; waiting forms are reviewed again. */
export function advanceApplicationFacts(store: JobStore): void {
  store
    .sql(
      "UPDATE application_facts_revision SET revision=revision+1, changed_at=? WHERE id=1",
    )
    .run(Date.now());
}

/** Waiting applications that will read their facts again. */
export function applicationsDueForRecheck(store: JobStore): Set<number> {
  return new Set(
    (
      store
        .sql(
          `SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE ${DUE_FOR_FACTS_RECHECK}`,
        )
        .all() as { id: number }[]
    ).map((row) => row.id),
  );
}

type FactsRecheckQuestion = {
  questionId: number;
  question: string;
  input: string;
  choices: string[];
  site: string;
  country?: string;
  /** Why this particular field stopped Apply, even on a shared card. */
  previousReason?: string;
  /** Structured check marker Apply recorded when pausing on this field, if any. */
  askCheck?: string;
  /** True when Apply marked this question as specific to this role. */
  roleSpecific?: true;
  /** What the asking model said about reuse, when it said anything. */
  answerScope?: string;
  /** The asking model's canonical fact for this question, when it named one. */
  factKey?: string;
};

type FactsRecheckApplication = {
  applicationId: number;
  employer: string;
  role: string;
  location: string | null;
  /** Key into `changes`: what changed since this form last read its facts. */
  changesSince: string;
  openQuestions: FactsRecheckQuestion[];
};

export type FactsRecheckReview = {
  revision: number;
  /** Every form this review settles, including those with nothing new. */
  considered: number[];
  /** Forms with something new to judge, for the model. */
  applications: FactsRecheckApplication[];
  /**
   * What changed, by the revision a form last read. Null when that read
   * predates the record of facts (its earlier facts are unknown).
   */
  changes: Record<string, FactChange[] | null>;
  /**
   * Every current fact: the Profile (with the original resume text and work
   * history), saved answers and applying permissions. A change is judged
   * against all of them (turning on "My CV history is complete" answers a
   * prior-employment question only once the resume shows who is listed).
   */
  currentFacts: Facts;
};

/**
 * Waiting forms whose facts changed since they last read or were reviewed,
 * once the person's edits have settled. Null when there is nothing to review.
 */
export function factsRecheckReview(
  store: JobStore,
  settledBy: number,
): FactsRecheckReview | null {
  const { revision, changed_at } = currentRevision(store);
  if (changed_at > settledBy) return null;
  const forms = store
    .sql(
      `SELECT a.id, a.facts_revision, a.facts_triaged, j.company, j.title, j.location
       FROM applications a JOIN jobs j ON j.id=a.job_id
       WHERE ${WAITING_ON_A_FACT}
         AND a.answer_recheck_at IS NULL
         AND max(a.facts_revision, a.facts_triaged) < ?
         AND NOT ${HAS_PENDING_PERSONAL_WORK}
         AND ${HAS_APPLY_READY_RESUME}
       ORDER BY a.id`,
    )
    .all(revision) as Array<{
    id: number;
    facts_revision: number;
    facts_triaged: number;
    company: string;
    title: string;
    location: string | null;
  }>;
  if (!forms.length) return null;
  ensureFactsSnapshot(store);
  const now = readFacts(store);
  const changes: Record<string, FactChange[] | null> = {};
  for (const read of new Set(forms.map((form) => form.facts_revision))) {
    const snapshot = readFactsSnapshot(store, read);
    changes[`since_${read}`] = snapshot ? diffSnapshot(snapshot, now) : null;
  }
  // A form the model already reviewed has nothing new when no fact differs
  // from the ones that review saw. Any difference goes to the model.
  const unchangedSinceTriaged = new Map<number, boolean>();
  for (const form of forms) {
    if (
      form.facts_triaged <= form.facts_revision ||
      unchangedSinceTriaged.has(form.facts_triaged)
    )
      continue;
    const snapshot = readFactsSnapshot(store, form.facts_triaged);
    unchangedSinceTriaged.set(
      form.facts_triaged,
      snapshot !== undefined && diffSnapshot(snapshot, now).length === 0,
    );
  }
  const questions = store
    .sql(
      `SELECT n.application_id, t.id, t.input, t.multiple, t.answer_scope, t.fact_key,
         COALESCE(json_extract(n.question_context_json,'$.options'), t.options_json) AS options_json,
         COALESCE(json_extract(n.question_context_json,'$.country'), t.country) AS country,
         json_extract(
           COALESCE(json_extract(n.question_context_json,'$.askReasonJson'), t.ask_reason_json),
           '$.detail'
         ) AS previous_reason,
         json_extract(
           COALESCE(json_extract(n.question_context_json,'$.askReasonJson'), t.ask_reason_json),
           '$.check'
         ) AS ask_check,
         json_extract(
           COALESCE(json_extract(n.question_context_json,'$.askReasonJson'), t.ask_reason_json),
           '$.roleSpecific'
         ) AS role_specific,
         COALESCE(json_extract(n.question_context_json,'$.prompt'), t.prompt) AS prompt,
         COALESCE(json_extract(n.question_context_json,'$.siteOrigin'), t.site_origin) AS site
       FROM application_needs_you n
       JOIN applications a ON a.id=n.application_id AND n.attempt=a.attempt
       JOIN needs_you t ON t.id=n.task_id
       WHERE t.resolved_at IS NULL AND t.kind='question'
         AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
         AND n.application_id IN (SELECT value FROM json_each(?))
       ORDER BY t.id`,
    )
    .all(JSON.stringify(forms.map((form) => form.id))) as Array<{
    application_id: number;
    id: number;
    input: string;
    multiple: number;
    options_json: string;
    answer_scope: string | null;
    fact_key: string | null;
    country: string | null;
    previous_reason: string | null;
    ask_check: string | null;
    role_specific: number | boolean | null;
    prompt: string;
    site: string;
  }>;
  const applications = forms
    .filter(
      (form) =>
        changes[`since_${form.facts_revision}`]?.length !== 0 &&
        !(
          form.facts_triaged > form.facts_revision &&
          unchangedSinceTriaged.get(form.facts_triaged)
        ),
    )
    .map(
      (form): FactsRecheckApplication => ({
        applicationId: form.id,
        employer: form.company,
        role: form.title,
        location: form.location,
        changesSince: `since_${form.facts_revision}`,
        openQuestions: questions
          .filter((row) => row.application_id === form.id)
          .map((row) => ({
            questionId: row.id,
            question: row.prompt,
            input:
              row.input === "choice" && row.multiple
                ? "multi_choice"
                : row.input,
            choices: JSON.parse(row.options_json) as string[],
            site: row.site,
            ...(row.country ? { country: row.country } : {}),
            ...(row.previous_reason
              ? { previousReason: row.previous_reason }
              : {}),
            ...(row.ask_check ? { askCheck: row.ask_check } : {}),
            ...(row.role_specific ? { roleSpecific: true as const } : {}),
            ...(row.answer_scope ? { answerScope: row.answer_scope } : {}),
            ...(row.fact_key ? { factKey: row.fact_key } : {}),
          })),
      }),
    )
    .filter((form) =>
      form.openQuestions.some((question) => question.input !== "file"),
    );
  const used = new Set(applications.map((form) => form.changesSince));
  const shown = Object.fromEntries(
    Object.entries(changes).filter(([key]) => used.has(key)),
  );
  return {
    revision,
    considered: forms.map((form) => form.id),
    applications,
    changes: shown,
    currentFacts: now,
  };
}
