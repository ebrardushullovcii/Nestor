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
import type { JobStore } from "./job-store";
import {
  readApplyingPermissions,
  withApplyingPermissionDefaults,
  type ApplyingPermissionsFact,
} from "./preferences-store";
import { createProfileStore } from "./profile-store";
import { HAS_APPLY_READY_RESUME } from "./shortlist-status";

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
export const DUE_FOR_FACTS_RECHECK = `${WAITING_ON_A_FACT}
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

type Facts = {
  profile: unknown;
  savedAnswers: unknown[];
  permissions: ApplyingPermissionsFact;
};

function currentRevision(store: JobStore) {
  return store
    .sql(
      "SELECT revision, changed_at FROM application_facts_revision WHERE id=1",
    )
    .get() as { revision: number; changed_at: number };
}

/**
 * Answers the person kept to one employer that Apply now offers every role
 * there (`earlierEmployerAnswers`): the model's employer question unless the
 * person narrowed or withdrew it, and any answer they widened to the
 * employer. Each says who asked, so the review judges it like Apply does.
 * The SQL repeats `employer-answer-edits` fragments, which import this module.
 */
function keptEmployerAnswers(store: JobStore): unknown[] {
  const rows = store
    .sql(
      `SELECT t.id, t.prompt, t.options_json, COALESCE(e.answer, t.answer) AS answer,
         (SELECT json_group_array(json_object('employer', j.company, 'role', j.title))
          FROM (SELECT DISTINCT j.company, j.title, a.id FROM application_needs_you n
            JOIN applications a ON a.id=n.application_id JOIN jobs j ON j.id=a.job_id
            WHERE n.task_id=t.id ORDER BY a.id) j) AS asked_by
       FROM needs_you t LEFT JOIN employer_answer_edits e ON e.task_id=t.id
       WHERE t.kind='question' AND t.input<>'file' AND t.answer_scope='employer'
         AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
         AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
         AND COALESCE(e.scope, CASE WHEN t.question_employer_key IS NOT NULL
           THEN 'employer' ELSE 'role' END)='employer'
       ORDER BY t.id`,
    )
    .all() as Array<{
    prompt: string;
    options_json: string;
    answer: string;
    asked_by: string;
  }>;
  return rows.flatMap((row) => {
    const askedBy = JSON.parse(row.asked_by) as Array<{
      employer: string;
      role: string;
    }>;
    const employer = askedBy[0]?.employer;
    if (!employer) return [];
    const choices = JSON.parse(row.options_json) as string[];
    return [
      {
        question: row.prompt,
        answer: row.answer,
        ...(choices.length ? { choices } : {}),
        usedOn: `${employer} roles only`,
        keptToEmployer: employer,
        askedBy,
      },
    ];
  });
}

function readFacts(store: JobStore): Facts {
  return {
    profile: createProfileStore(store).read(),
    savedAnswers: [
      ...store
        .sql(
          `SELECT prompt AS question, answer, country, site_origin, needs_confirmation,
             fact_key, option_fallback_json
           FROM form_answers ORDER BY id`,
        )
        .all()
        .map((row) => ({
          question: row.question,
          answer: row.answer,
          ...(row.country ? { country: row.country } : {}),
          usedOn: row.site_origin ? row.site_origin : "every site",
          ...(row.needs_confirmation ? { suggestionOnly: true } : {}),
          // Present only when set, so earlier records of facts still compare.
          ...(row.fact_key ? { factKey: row.fact_key } : {}),
          // A rule such as "Albania when a list leaves out Kosovo" is a fact:
          // adding or changing it must reach the forms waiting on that list.
          ...(row.option_fallback_json
            ? {
                optionFallback: JSON.parse(
                  String(row.option_fallback_json),
                ) as unknown,
              }
            : {}),
        })),
      ...keptEmployerAnswers(store),
    ],
    permissions: readApplyingPermissions(store),
  };
}

/**
 * Keeps the facts a form reads at this revision, so a later review can tell
 * its model exactly what changed since. Facts change only with the revision.
 */
export function ensureFactsSnapshot(store: JobStore): void {
  const { revision } = currentRevision(store);
  const existing = store
    .sql(
      "SELECT permissions_json FROM application_facts_snapshot WHERE revision=?",
    )
    .get(revision) as { permissions_json: string | null } | undefined;
  if (existing && existing.permissions_json !== null) return;
  const facts = readFacts(store);
  if (existing) {
    store
      .sql(
        "UPDATE application_facts_snapshot SET permissions_json=? WHERE revision=?",
      )
      .run(JSON.stringify(facts.permissions), revision);
    return;
  }
  store
    .sql(
      "INSERT INTO application_facts_snapshot(revision, profile_json, answers_json, permissions_json) VALUES (?,?,?,?)",
    )
    .run(
      revision,
      JSON.stringify(facts.profile),
      JSON.stringify(facts.savedAnswers),
      JSON.stringify(facts.permissions),
    );
}

export type FactChange = {
  fact: string;
  before?: unknown;
  after?: unknown;
  added?: unknown[];
  removed?: unknown[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every fact that differs, with its path; lists compare as sets of items. */
export function diffFacts(
  before: unknown,
  after: unknown,
  path = "",
): FactChange[] {
  if (isRecord(before) && isRecord(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .sort()
      .flatMap((key) =>
        diffFacts(before[key], after[key], path ? `${path}.${key}` : key),
      );
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const key = (item: unknown) => JSON.stringify(item);
    const had = new Set(before.map(key));
    const has = new Set(after.map(key));
    const added = after.filter((item) => !had.has(key(item)));
    const removed = before.filter((item) => !has.has(key(item)));
    return added.length || removed.length
      ? [
          {
            fact: path,
            ...(added.length ? { added } : {}),
            ...(removed.length ? { removed } : {}),
          },
        ]
      : [];
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [
    {
      fact: path,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    },
  ];
}

export type FactsRecheckQuestion = {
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

export type FactsRecheckApplication = {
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

type FactsSnapshotRow = {
  profile_json: string;
  answers_json: string;
  permissions_json: string | null;
};

function readFactsSnapshot(
  store: JobStore,
  revision: number,
): FactsSnapshotRow | undefined {
  return store
    .sql(
      "SELECT profile_json, answers_json, permissions_json FROM application_facts_snapshot WHERE revision=?",
    )
    .get(revision) as FactsSnapshotRow | undefined;
}

function diffSnapshot(snapshot: FactsSnapshotRow, now: Facts): FactChange[] {
  return [
    ...diffFacts(JSON.parse(snapshot.profile_json), now.profile).map(
      (change) => ({ ...change, fact: `profile.${change.fact}` }),
    ),
    ...diffFacts(
      JSON.parse(snapshot.answers_json),
      now.savedAnswers,
      "savedAnswers",
    ),
    ...(snapshot.permissions_json !== null
      ? diffFacts(
          withApplyingPermissionDefaults(JSON.parse(snapshot.permissions_json)),
          now.permissions,
          "permissions",
        )
      : [{ fact: "permissions", after: now.permissions }]),
  ];
}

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

/**
 * Records the model's review of `revision`: every considered form is current
 * with it, and the forms it named read their facts again.
 */
export function recordFactsRecheck(
  store: JobStore,
  revision: number,
  considered: readonly number[],
  reopen: readonly number[],
): number[] {
  return store.transaction(() => {
    const { changed_at } = currentRevision(store);
    const named = new Set(reopen);
    const ids = JSON.stringify(considered.filter((id) => named.has(id)));
    const reopened = (
      store
        .sql(
          `UPDATE applications SET answer_recheck_at=?, answer_recheck_revision=?
           WHERE id IN (SELECT value FROM json_each(?)) AND state='needs_you'
             AND answer_recheck_at IS NULL AND max(facts_revision, facts_triaged) < ?
           RETURNING id, job_id`,
        )
        .all(changed_at, revision, ids, revision) as {
        id: number;
        job_id: number;
      }[]
    ).sort((a, b) => a.id - b.id);
    store
      .sql(
        `UPDATE applications SET facts_triaged=?
         WHERE id IN (SELECT value FROM json_each(?)) AND facts_triaged < ?`,
      )
      .run(revision, JSON.stringify(considered), revision);
    // Keep only the facts some unfinished form read or was last reviewed on, and the current ones.
    store
      .sql(
        `DELETE FROM application_facts_snapshot
         WHERE revision < (SELECT revision FROM application_facts_revision WHERE id=1)
           AND revision NOT IN (
             SELECT facts_revision FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
             UNION
             SELECT facts_triaged FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
               AND facts_triaged > 0
             UNION
             SELECT answer_recheck_revision FROM applications
             WHERE state IN ('queued','running','needs_you','ready','submitting')
               AND answer_recheck_revision IS NOT NULL
           )`,
      )
      .run();
    if (reopened.length)
      store.notify({
        cause: "application",
        stages: [],
        ids: reopened.map((row) => row.job_id),
        searchId: null,
      });
    return reopened.map((row) => row.id);
  });
}

/**
 * Undoing a change of facts withdraws the reopenings its review made for
 * forms that have not read it yet; they are reviewed again with the restored
 * facts, which for them usually means nothing changed. The transaction
 * recording the undo advances the revision once for all restored facts.
 */
export function withdrawFactsRecheck(store: JobStore, fromRevision: number) {
  store
    .sql(
      `UPDATE applications SET answer_recheck_at=NULL, answer_recheck_revision=NULL
       WHERE answer_recheck_revision >= ? AND state='needs_you'`,
    )
    .run(fromRevision);
}
