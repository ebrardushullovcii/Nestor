import { ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX } from "@nestor/contracts";
import {
  readApplyingPermissions,
  withApplyingPermissionDefaults,
  type ApplyingPermissionsFact,
} from "../../../profile/applying-permissions";
import { createProfileStore } from "../../../profile/profile-store";
import type { JobStore } from "../../../shared/store";

export const ELIGIBILITY_CONFIRM = `t.answer_key GLOB '${ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX}*'`;
export const NOT_ELIGIBILITY_CONFLICT_CONFIRM = `NOT (${ELIGIBILITY_CONFIRM})`;

export type Facts = {
  profile: unknown;
  savedAnswers: unknown[];
  permissions: ApplyingPermissionsFact;
};

export function currentRevision(store: JobStore) {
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

export function readFacts(store: JobStore): Facts {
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
function diffFacts(before: unknown, after: unknown, path = ""): FactChange[] {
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

type FactsSnapshotRow = {
  profile_json: string;
  answers_json: string;
  permissions_json: string | null;
};

export function readFactsSnapshot(
  store: JobStore,
  revision: number,
): FactsSnapshotRow | undefined {
  return store
    .sql(
      "SELECT profile_json, answers_json, permissions_json FROM application_facts_snapshot WHERE revision=?",
    )
    .get(revision) as FactsSnapshotRow | undefined;
}

export function diffSnapshot(
  snapshot: FactsSnapshotRow,
  now: Facts,
): FactChange[] {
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
