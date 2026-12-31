/**
 * The Needs you workbench: one read that sorts every open item into Answer
 * once, Do on a page and Write or upload, and the bulk actions behind it
 * (answer a group, skip, park, archive closed, promote saved answers), each
 * recorded in one undo entry.
 *
 * Items are sorted by their own structure (kind, input, scope, the apply
 * model's fact links), never by reading their words. Answers are the
 * person's; nothing here judges them.
 */
import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  NEEDS_YOU_TRIAGE_COMMANDS,
  PROFILE_ANSWER_TARGETS,
  ProfileAnswerTargetSchema,
  WorkbenchDraftSchema,
  cleanFormQuestionPrompt,
  ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX,
  isEligibilityConflictConfirmKey,
  isRoleAnswerDraft,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  normalizeFormQuestionPrompt,
  profileTargetFitsInput,
  reusableAnswerCountry,
  waitingQuestionKey,
  sameWaitingQuestion,
  type EmployerAnswerUse,
  type NeedsYouAnswerGroup,
  type NeedsYouAnswerScope,
  type NeedsYouBucket,
  type NeedsYouPageGroup,
  type NeedsYouTask,
  type NeedsYouAlsoWaiting,
  type NeedsYouTriage,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
  type NeedsYouTriageItem,
  type ProfileAnswerTarget,
  type ProfileFields,
  type RememberFormAnswerInput,
  type WaitingQuestion,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";

import {
  advanceApplicationFacts,
  applicationsDueForRecheck,
  ensureFactsSnapshot,
  withdrawFactsRecheck,
} from "./answer-recheck";

import { createPriorRoleDecisions } from "./prior-role-decisions";
import {
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  KEPT_EMPLOYER_ANSWER,
  employerAnswerSourceId,
  linkedAnswerSourceId,
} from "./employer-answer-edits";
import { normalizeEmployerKey, strictEmployerKey } from "./employer-needs-you";

import { readSiteProfileSteps } from "../job-sites/job-sites";
import { groupAnswerCards } from "./needs-you-answer-cards";
import { createPreferencesStore } from "../profile/preferences-store";

import { createProfileStore } from "../profile/profile-store";
import {
  APPLICATION_NOT_ARCHIVED,
  NEEDS_YOU_ITEM_IS_OPEN_WORK,
  liveApplicationWaitsOnItem,
} from "../status/status";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { invalidateEmployerFits } from "../fit/employer-fits";
import {
  effectiveTaskCountryScope,
  inputOf,
  toTask,
  type Task,
} from "./needs-you-task";
import { countApplicationActions } from "../status/application-status-reads";

const SKIPPED_IN_NEEDS_YOU = "Skipped in Needs you.";
/** A standing fact line for a question the person chose not to answer. */
const DECLINED_FACT_PREFIX = "I chose not to answer";
const DECLINED_FACT_RULE =
  'Don\'t ask me again. Leave it blank where it is optional; where a form requires it, use a "prefer not to say" choice if there is one, otherwise decide from my other facts without asking me.';
// A Workbench editor stores one draft for all of the questions it covers.
// All items can store just a "save for next time" preference. That is not
// text to overwrite when the person explicitly reviews a role-only answer.
const DRAFTED_QUESTION_IDS = `WITH drafts AS (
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
const EFFECTIVE_COUNTRY = `CASE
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
const STANDING_FACTS = "applicationFacts.standingFacts";

function effectiveCountryScope(task: Task, parsed: NeedsYouTask): string {
  return effectiveTaskCountryScope(task.country, parsed.askReason, task.id);
}

type Row = Record<string, SQLInputValue>;
type UndoTable =
  | "application_facts_revision"
  | "employer_answer_edits"
  | "employer_answer_history"
  | "needs_you"
  | "applications"
  | "application_instructions"
  | "application_needs_you"
  | "needs_you_drafts"
  | "form_answers"
  | "profile"
  | "profile_items"
  | "profile_settings";
const KEYS: Record<UndoTable, readonly string[]> = {
  application_facts_revision: ["id"],
  employer_answer_edits: ["task_id"],
  employer_answer_history: ["id"],
  needs_you: ["id"],
  applications: ["id"],
  application_instructions: ["application_id"],
  application_needs_you: ["application_id", "field_key"],
  needs_you_drafts: ["task_id"],
  form_answers: ["id"],
  profile: ["id"],
  profile_items: ["id"],
  profile_settings: ["id"],
};
const RESTORE_ORDER: Record<UndoTable, number> = {
  profile: 0,
  profile_items: 0,
  profile_settings: 0,
  form_answers: 0,
  applications: 1,
  application_instructions: 2,
  // After its question is back as the action found it.
  employer_answer_edits: 5,
  employer_answer_history: 5,
  application_needs_you: 2,
  needs_you: 3,
  // Restore a draft only after its question successfully reopened.
  needs_you_drafts: 4,
  // Once the applications it marks are back as the action found them.
  application_facts_revision: 5,
};
interface UndoItem {
  table: UndoTable;
  key: Row;
  before: Row | null;
  after: Row | null;
}

/**
 * Row snapshots for one workbench action. Undo restores a row only while it
 * is still as the action left it, so later work is never overwritten.
 */
function createJournal(store: JobStore) {
  const { sql } = store;
  // Match the question targets in details(). Earlier attempts remain linked
  // for Apply's answer history, but they are no longer asking the person.
  const waitingQuestion =
    "n.attempt = a.attempt AND a.state IN ('needs_you', 'failed')";
  const where = (table: UndoTable) =>
    KEYS[table].map((column) => `${column} = ?`).join(" AND ");
  const keyOf = (table: UndoTable, row: Row): Row =>
    Object.fromEntries(KEYS[table].map((column) => [column, row[column]!]));
  const read = (table: UndoTable, key: Row): Row | null =>
    (sql(`SELECT * FROM ${table} WHERE ${where(table)}`).get(
      ...KEYS[table].map((column) => key[column]!),
    ) as Row | undefined) ?? null;
  const same = (a: Row | null, b: Row | null) =>
    JSON.stringify(a) === JSON.stringify(b);
  // The model's review of waiting forms records its own bookkeeping on an
  // application after an answer. That is not later work Undo must protect:
  // withdrawing the answer also withdraws the reopenings its review made.
  const unchanged = (item: UndoItem) => {
    const now = read(item.table, item.key);
    if (item.table !== "applications" || !now || !item.after)
      return same(now, item.after);
    const reviewed = now.answer_recheck_revision != null;
    const strip = (row: Row) => {
      const copy: Row = { ...row };
      delete copy.facts_triaged;
      delete copy.answer_recheck_revision;
      if (reviewed) delete copy.answer_recheck_at;
      return copy;
    };
    return same(strip(now), strip(item.after));
  };
  return {
    begin() {
      const items = new Map<string, Omit<UndoItem, "after">>();
      const watches: Array<{
        table: UndoTable;
        filter: string;
        params: SQLInputValue[];
      }> = [];
      const capture = (table: UndoTable, key: Row, inserted = false) => {
        const id = JSON.stringify([table, key]);
        if (!items.has(id))
          items.set(id, {
            table,
            key,
            before: inserted ? null : read(table, key),
          });
      };
      return {
        capture,
        /** Every row matching now, and any the action adds that match too. */
        captureWhere(
          table: UndoTable,
          filter: string,
          params: SQLInputValue[],
        ) {
          for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
            ...params,
          ) as Row[])
            capture(table, keyOf(table, row));
          watches.push({ table, filter, params });
        },
        finish(action: string): number | null {
          for (const { table, filter, params } of watches)
            for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
              ...params,
            ) as Row[]) {
              const key = keyOf(table, row);
              const id = JSON.stringify([table, key]);
              if (!items.has(id)) items.set(id, { table, key, before: null });
            }
          const changed = [...items.values()]
            .map((item) => ({ ...item, after: read(item.table, item.key) }))
            // A split also depends on the original shared question and the
            // selected application, even when neither row itself changed.
            .filter(
              (item) =>
                action === "scoped_answer" || !same(item.before, item.after),
            );
          if (!changed.length) return null;
          return Number(
            sql(
              "INSERT INTO needs_you_bulk_undo(at, action, items_json) VALUES (?, ?, ?)",
            ).run(Date.now(), action, JSON.stringify(changed)).lastInsertRowid,
          );
        },
      };
    },
    undo(undoId: number) {
      const saved = sql(
        "SELECT action, items_json FROM needs_you_bulk_undo WHERE id = ?",
      ).get(undoId) as { action: string; items_json: string } | undefined;
      const items = saved ? (JSON.parse(saved.items_json) as UndoItem[]) : [];
      // Count actual starts from this edit, not skipped journal rows. A
      // manual retry after Stop has a different queue transition.
      const resumed = () =>
        items.filter(
          ({ table, before, after }) =>
            table === "applications" &&
            before?.state !== "queued" &&
            after?.state === "queued" &&
            sql(`SELECT 1 FROM application_answer_runs WHERE application_id = ?
              AND answered_attempt = ? AND queued_at = ? AND started_at IS NOT NULL`).get(
              after.id!,
              after.attempt!,
              after.queued_at!,
            ),
        ).length;
      const tables = new Set<UndoTable>();
      let changed = 0;
      let skipped = 0;
      // A split is atomic. The application and link snapshots must still
      // match, including the attempt. A task with only retired siblings
      // may already be closed by the unlink trigger. Check for a competing
      // open task now, then check for waiters after restoring the links.
      if (
        saved?.action === "scoped_answer" &&
        items.some(
          (item) =>
            (item.table !== "application_facts_revision" && !unchanged(item)) ||
            (item.before &&
              item.table === "needs_you" &&
              item.before.resolved_at === null &&
              hasOpenTwin(item.before)),
        )
      ) {
        sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
        return {
          changed: 0,
          skipped: items.length,
          tables,
          alreadyResumed: resumed(),
        };
      }
      // A change to an answer kept for one employer and its line in the
      // change history go together: once a later change replaced it, the
      // history keeps it as it happened.
      if (
        saved?.action === "employer_answer" &&
        items.some(
          (item) =>
            item.table !== "application_facts_revision" && !unchanged(item),
        )
      ) {
        sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
        // The facts revision is bookkeeping, not one of the person's rows.
        const rows = items.filter(
          (item) => item.table !== "application_facts_revision",
        );
        return { changed: 0, skipped: rows.length, tables };
      }
      // Reopen an item after its applications and links, before its draft.
      const ordered = [...items].sort(
        (a, b) => RESTORE_ORDER[a.table] - RESTORE_ORDER[b.table],
      );
      const applicationsBefore = new Map(
        items
          .filter((item) => item.table === "applications")
          .map((item) => [Number(item.key.id), item.before]),
      );
      for (const item of ordered) {
        if (same(item.before, item.after)) continue;
        if (item.table === "application_facts_revision") {
          // Withdrawing an answer changes the facts again; the revision only
          // moves forward. Reopenings made for it are withdrawn from forms
          // that have not read it; each form's next review compares the
          // facts it last read with the restored ones.
          if (item.after)
            withdrawFactsRecheck(store, Number(item.after.revision));
          tables.add(item.table);
          continue;
        }
        if (!unchanged(item)) {
          skipped++;
          continue;
        }
        const before = item.before;
        if (
          before &&
          conflicts(item.table, before, item.after, applicationsBefore)
        ) {
          skipped++;
          continue;
        }
        if (!before) {
          sql(`DELETE FROM ${item.table} WHERE ${where(item.table)}`).run(
            ...KEYS[item.table].map((column) => item.key[column]!),
          );
        } else {
          if (
            item.table === "needs_you" &&
            before.kind === "question" &&
            before.resolved_at === null &&
            item.after?.answer != null
          ) {
            keepAnswerForLaterWork(item.after);
            // Only fields returning to the open question lose their source.
            sql(`UPDATE application_needs_you SET question_context_json =
              NULLIF(json_remove(question_context_json, '$.resolvedByAnswerId'), '{}')
              WHERE task_id = ? AND json_extract(question_context_json, '$.resolvedByAnswerId') IS NOT NULL`).run(
              before.id!,
            );
          }
          const columns = Object.keys(before);
          sql(
            `INSERT INTO ${item.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
             ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
          ).run(...columns.map((column) => before[column]!));
        }
        tables.add(item.table);
        changed++;
      }
      sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
      return {
        changed,
        skipped,
        tables,
        alreadyResumed: skipped ? resumed() : 0,
      };
    },
  };
  function hasOpenTwin(before: Row) {
    return !!sql(
      "SELECT 1 FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ? AND site_origin = ? AND resolved_at IS NULL AND id <> ?",
    ).get(
      before.kind!,
      before.answer_key!,
      before.country!,
      before.site_origin!,
      before.id!,
    );
  }

  function keepAnswerForLaterWork(answered: Row) {
    // When only part of a shared answer can be undone, a later edit of the
    // reopened question must not change what a running form already received.
    const moved =
      sql(`SELECT DISTINCT n.application_id FROM application_needs_you n
      JOIN applications a ON a.id = n.application_id
      WHERE n.task_id = ? AND NOT (${waitingQuestion})`).all(answered.id!);
    if (!moved.length) return;
    const columns = Object.keys(answered)
      .filter((key) => key !== "id")
      .join(", ");
    const { lastInsertRowid } = sql(
      `INSERT INTO needs_you (${columns}) SELECT ${columns} FROM needs_you WHERE id = ?`,
    ).run(answered.id!);
    const ids = JSON.stringify(moved.map((row) => row.application_id));
    for (const table of ["application_needs_you", "application_answer_runs"]) {
      sql(`UPDATE ${table} SET task_id = ? WHERE task_id = ?
        AND application_id IN (SELECT value FROM json_each(?))`).run(
        lastInsertRowid,
        answered.id!,
        ids,
      );
    }
  }

  /**
   * A restored row may not take another row's unique place, point at a row
   * that is gone, tie an item to an application that has moved on, or
   * reopen an item nothing waits on any more.
   */
  function conflicts(
    table: UndoTable,
    before: Row,
    after: Row | null,
    applicationsBefore: ReadonlyMap<number, Row | null>,
  ): boolean {
    if (table === "application_instructions") {
      const earlier = applicationsBefore.get(Number(before.application_id));
      return (
        !earlier ||
        !same(read("applications", { id: before.application_id! }), earlier)
      );
    }
    if (table === "application_needs_you") {
      // A source remap keeps the same task and attempt. Even historical
      // links can be restored if unchanged and the site answer is back.
      if (
        after &&
        before.task_id === after.task_id &&
        before.attempt === after.attempt
      )
        return !sql(`SELECT 1 FROM form_answers
          WHERE id = json_extract(?, '$.resolvedByAnswerId')`).get(
          before.question_context_json!,
        );
      const application = read("applications", { id: before.application_id! });
      if (!application || !read("needs_you", { id: before.task_id! }))
        return true;
      // The link returns only to the application as the action found it.
      const earlier = applicationsBefore.get(Number(before.application_id));
      return earlier !== undefined
        ? !same(application, earlier)
        : application.attempt !== before.attempt;
    }
    if (table === "needs_you_drafts")
      return read("needs_you", { id: before.task_id! })?.resolved_at !== null;
    if (table === "form_answers")
      return !!sql(
        "SELECT 1 FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND id <> ?",
      ).get(
        before.answer_key!,
        before.country!,
        before.site_origin!,
        before.id!,
      );
    if (table === "needs_you" && before.resolved_at === null) {
      const waiter =
        before.kind === "question"
          ? waitingQuestion
          : "n.attempt <= a.attempt AND a.state IN ('queued', 'running', 'needs_you', 'failed')";
      return (
        hasOpenTwin(before) ||
        !sql(`SELECT 1 WHERE EXISTS (SELECT 1 FROM application_needs_you n
            JOIN applications a ON a.id = n.application_id
            WHERE n.task_id = ? AND ${waiter})
          OR EXISTS (SELECT 1 FROM source_needs_you WHERE task_id = ?)`).get(
          before.id!,
          before.id!,
        )
      );
    }
    if (table === "applications" && before.job_id != null)
      return !sql("SELECT 1 FROM jobs WHERE id = ?").get(before.job_id);
    return false;
  }
}

interface Link {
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

function waitingApplications(links: readonly Link[]) {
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
const isClosedPosting = (link: Link) =>
  link.posting_closed === 1 || link.hide_owner === "closed_listing";
/** A link through which a live application waits on its item (status.ts decides). */
const waitsOnItem = (link: Pick<Link, "waits">) => link.waits === 1;

function rankCompanies(links: readonly Link[]): string[] {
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
const perApplicationTask = (task: Pick<Task, "prompt" | "answer_key">) =>
  perApplicationPrompt(task.prompt) ||
  isEligibilityConflictConfirmKey(task.answer_key);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizePromptTokens(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const UNSTATED_COMPANY_NAMES = new Set([
  "company not stated",
  "company not stated on card",
  "unknown",
]);

/**
 * Employer identity key for prompt bleed detection. Uses `strictEmployerKey`
 * when available and falls back to the full normalized company name when
 * suffix-stripping alone would drop a real multi-word employer name like
 * "BE Associates" (whose first word is only 2 characters).
 */
function promptEmployerKey(company: string): string | null {
  const strict = strictEmployerKey(company);
  if (strict) return strict;
  const normalized = normalizePromptTokens(company);
  if (!normalized || UNSTATED_COMPANY_NAMES.has(normalized)) return null;
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length === 1 && normalized.length < 4) return null;
  if (normalized.length < 4) return null;
  return normalized;
}

/**
 * True when a question prompt explicitly mentions `company` by name.
 * Requires a key of at least 4 characters (or 2+ words) matched on whole-word
 * boundaries so short common words never collide.
 */
function promptNamesEmployer(prompt: string, company: string): boolean {
  const key = promptEmployerKey(company);
  if (!key) return false;
  const tokens = key.split(" ").filter(Boolean);
  if (tokens.length === 1 && key.length < 4) return false;
  const normalizedPrompt = normalizePromptTokens(prompt);
  if (!normalizedPrompt) return false;
  return new RegExp(`(?:^| )${escapeRegExp(key)}(?: |$)`, "u").test(
    normalizedPrompt,
  );
}

function namedEmployersInPrompt(
  prompt: string,
  companies: readonly string[],
): { keys: Set<string>; companies: string[] } {
  const keys = new Set<string>();
  const matched: string[] = [];
  for (const company of companies) {
    const trimmed = company.trim();
    if (!trimmed || !promptNamesEmployer(prompt, trimmed)) continue;
    const key = promptEmployerKey(trimmed);
    if (key) keys.add(key);
    if (!matched.includes(trimmed)) matched.push(trimmed);
  }
  return { keys, companies: matched };
}

function generalizeEmployerNamedPrompt(
  prompt: string,
  leakedCompanies: readonly string[],
  replacement: string,
): string {
  let result = prompt;
  for (const company of leakedCompanies) {
    const trimmed = company.trim();
    if (!trimmed) continue;
    const rawExact = escapeRegExp(trimmed);
    const strict = promptEmployerKey(trimmed);
    const strictPattern = strict
      ? strict.split(" ").filter(Boolean).map(escapeRegExp).join("[\\s.,&/-]+")
      : null;
    const candidates = [
      rawExact,
      ...(strictPattern && strictPattern !== rawExact ? [strictPattern] : []),
    ];
    for (const candidate of candidates) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${candidate})(?:'s|’s)?(?![\\p{L}\\p{N}])`,
        "giu",
      );
      result = result.replace(pattern, (match) => {
        const possessive = /(?:'s|’s)$/iu.test(match);
        if (!possessive) return replacement;
        return replacement === "these employers"
          ? "these employers'"
          : `${replacement}'s`;
      });
    }
  }
  return result;
}

/**
 * Ensures a prompt displayed for `targetCompanies` never leaks another
 * employer's name from `linkedCompanies`. Prefers an employer-neutral field
 * prompt when available, otherwise generalizes the leaked employer name.
 */
function sanitizePromptForCompanies(
  prompt: string,
  linkedCompanies: readonly string[],
  targetCompanies: readonly string[],
  fallbackPrompts: readonly (string | null | undefined)[] = [],
): string {
  if (!linkedCompanies.length) return prompt;
  const targetKeys = new Set(
    targetCompanies
      .map((company) => promptEmployerKey(company))
      .filter((key): key is string => Boolean(key)),
  );
  const leaked = linkedCompanies.filter((company) => {
    if (!promptNamesEmployer(prompt, company)) return false;
    const key = promptEmployerKey(company);
    if (!key) return false;
    return !(targetKeys.size === 1 && targetKeys.has(key));
  });
  if (leaked.length === 0) return prompt;
  const allKnownCompanies = [
    ...new Set([...linkedCompanies, ...targetCompanies]),
  ];
  for (const candidate of fallbackPrompts) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    const candidateLeaks = allKnownCompanies.some((company) => {
      if (!promptNamesEmployer(trimmed, company)) return false;
      const key = promptEmployerKey(company);
      return !(key && targetKeys.size === 1 && targetKeys.has(key));
    });
    if (!candidateLeaks) return trimmed;
  }
  return generalizeEmployerNamedPrompt(
    prompt,
    leaked,
    targetKeys.size > 1 ? "these employers" : "this employer",
  );
}

function taskLinkedCompanies(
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

function isSharedQuestion(task: Task): boolean {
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
function answerGroupKey(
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
function answerCards(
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

type ChoiceLink = Pick<
  Link,
  | "task_id"
  | "application_id"
  | "company"
  | "field_origin"
  | "field_country"
  | "field_options"
  | "field_key"
>;

/** Same original question from one employer, presented once for manual
 * review. Each role keeps its own field, answer scope and history. */
function relatedChoices(
  store: JobStore,
  tasks: readonly Task[],
  live: readonly ChoiceLink[],
  edited: (id: number) => boolean,
) {
  const fields = new Map<number, ChoiceLink[]>();
  for (const link of live) {
    const group = fields.get(link.task_id) ?? [];
    group.push(link);
    fields.set(link.task_id, group);
  }
  const byForm = new Map<string, { shared: boolean; groups: ChoiceLink[][] }>();
  for (const task of tasks) {
    const input = inputOf(task);
    if (input !== "boolean" && input !== "choice") continue;
    const links = fields.get(task.id);
    const first = links?.[0];
    if (!links || !first || !strictEmployerKey(first.company)) continue;
    if (
      links.some(
        (f) =>
          f.company !== first.company || f.field_origin !== first.field_origin,
      )
    )
      continue;
    const options = first.field_options ?? task.options_json;
    const shared =
      task.kind === "question" &&
      task.source_id == null &&
      task.answer_scope === "employer" &&
      !task.blocked_url &&
      !edited(task.id) &&
      !perApplicationTask(task) &&
      links.every(
        (f) =>
          f.field_country === first.field_country &&
          (f.field_options ?? task.options_json) === options,
      );
    // A country-less eligibility fingerprint separates *saved answers*.
    // It need not split a manual review of identical employer form text.
    // Retain actual country and job scopes. Saving still uses each role's
    // original task, with its own fingerprint, via answerReviewedQuestions.
    const context = shared
      ? toTask(task).askReason?.eligibilityContext
      : undefined;
    const key = JSON.stringify([
      first.company,
      first.field_origin,
      input,
      shared
        ? [
            first.field_country,
            context?.country ?? task.country,
            context?.jobId,
            options,
            task.fact_key,
          ]
        : null,
    ]);
    const group = byForm.get(key) ?? { shared, groups: [] };
    group.groups.push(links);
    byForm.set(key, group);
  }
  const candidates = [...byForm.values()].filter((g) => g.groups.length > 1);
  if (!candidates.length) return [];
  // Only read descriptions for possible matches on the current attempt.
  const ids = new Set(
    candidates.flatMap((g) => g.groups.flat().map((f) => f.application_id)),
  );
  const descriptions = new Map<
    string,
    { text: string; linkedTo: number | null }
  >();
  for (const row of store
    .sql(
      `SELECT d.application_id, q.value ->> '$.id' AS field,
        q.value ->> '$.description' AS description, q.value ->> '$.existingQuestionId' AS linked
      FROM application_details d JOIN applications a ON a.id=d.application_id AND a.attempt=d.attempt,
        json_each(d.execution_json, '$.questions') q
      WHERE d.application_id IN (SELECT value FROM json_each(?))
        AND json_valid(d.execution_json) AND q.type='object'`,
    )
    .all(JSON.stringify([...ids]))) {
    if (typeof row.application_id === "number" && typeof row.field === "string")
      descriptions.set(`${row.application_id}:${row.field}`, {
        text: typeof row.description === "string" ? row.description.trim() : "",
        linkedTo: typeof row.linked === "number" ? row.linked : null,
      });
  }
  return candidates.flatMap(({ shared, groups }) => {
    const byText = new Map<string, number[]>();
    for (const links of groups) {
      const texts = new Set<string>();
      for (const link of links) {
        const field = descriptions.get(
          `${link.application_id}:${link.field_key}`,
        );
        if (field?.text) texts.add(field.text);
        // Older forms sometimes saved just a prompt and an explicit link
        // to this task. Keep that role on the task the model chose. Only
        // actual descriptions can link two different tasks for display.
        else if (shared && field?.linkedTo !== link.task_id) texts.add("");
      }
      const [text] = texts;
      if (!text || texts.size !== 1) continue;
      byText.set(text, [...(byText.get(text) ?? []), links[0]!.task_id]);
    }
    return [...byText].flatMap(([formText, taskIds]) =>
      taskIds.length > 1
        ? [
            {
              formText,
              taskIds,
              ...(shared ? { sharedCard: true as const } : {}),
            },
          ]
        : [],
    );
  });
}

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

interface NeedsYouBulkDeps {
  changed: () => void;
  get: (id: number) => Task | undefined;
  toTask: (row: Task) => NeedsYouTask;
  inputOf: (row: Task) => string;
  validateAnswer: (task: Task, answer: string) => string;
  resolve: (
    task: Task,
    answer: string | null,
    origin?: "reply" | "reuse",
    answerId?: number,
  ) => number;
  resolveExactMatches: (
    task: Task,
    answer: string,
    resolveMatch: NeedsYouBulkDeps["resolve"],
  ) => number;
  writeAnswer: (input: RememberFormAnswerInput) => number;
  /** Removes the copies kept to one site (recorded for the answer-change undo too). */
  forgetSiteAnswers: (key: string, country: string) => number[];
  savedAnswersChanged: () => void;
}

export function readNeedsYouDraft(row: Record<string, unknown>) {
  return WorkbenchDraftSchema.parse({
    answer: row.answer,
    remember: row.remember === 1,
    revision: row.revision,
    ...(typeof row.workbench_json === "string"
      ? { workbench: JSON.parse(row.workbench_json) as unknown }
      : {}),
  });
}

export function createNeedsYouBulk(store: JobStore, deps: NeedsYouBulkDeps) {
  const { sql } = store;
  const journal = createJournal(store);
  const priorDecisions = createPriorRoleDecisions(store);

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

  function answerProgress(): NeedsYouTriageCommandOutput<"answer_progress"> {
    // A dismissed newer answer must not uncover an older update for that role,
    // and archived applications stay out of Needs you once archived.
    return sql(`SELECT r.id AS progressId, a.id, j.id AS jobId, j.company, j.title,
        CASE WHEN r.started_at IS NOT NULL THEN r.answered_attempt + 1 END AS startedAttempt
      FROM application_answer_runs r
      JOIN applications a ON a.id=r.application_id JOIN jobs j ON j.id=a.job_id
      WHERE r.dismissed=0
        AND NOT EXISTS (
          SELECT 1 FROM tracker t
          WHERE t.job_id=j.id AND t.archived_at IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM application_answer_runs newer
          WHERE newer.application_id=r.application_id AND newer.id>r.id
        ) ORDER BY r.id DESC`).all() as NeedsYouTriageCommandOutput<"answer_progress">;
  }

  function dismissAnswerProgress(ids: number[]) {
    return Number(
      sql(`UPDATE application_answer_runs SET dismissed=1
        WHERE dismissed=0 AND id IN (SELECT value FROM json_each(?))`).run(
        JSON.stringify(ids),
      ).changes,
    );
  }

  /**
   * The waiting picks behind the Always option. A work-permit decision can
   * continue other work-permit decisions. It is never a saved answer to a
   * form question. Keep earlier untyped decisions and personal drafts local.
   */
  function eligibilityChoices() {
    const rows = sql(`SELECT t.id AS taskId, a.id AS applicationId, j.company,
        json_extract(t.ask_reason_json, '$.eligibilityConflict.kind') AS kind,
        t.parked_at IS NOT NULL AS parked,
        EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id=t.id AND trim(d.answer)<>'') AS drafted,
        NOT EXISTS (
          SELECT 1 FROM application_needs_you n2 JOIN needs_you t2 ON t2.id=n2.task_id
          WHERE n2.application_id=a.id AND n2.attempt=a.attempt
            AND t2.resolved_at IS NULL AND t2.id<>t.id
        ) AS ready
      FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
      JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      JOIN jobs j ON j.id=a.job_id
      WHERE t.resolved_at IS NULL AND t.kind='question'
        AND ${APPLICATION_NOT_ARCHIVED} AND t.answer_key=? || a.id AND n.field_key=t.answer_key
        AND a.state='needs_you' AND a.disposition IS NULL AND a.daily_run_owned=0
        AND a.submitted_at IS NULL AND a.posting_closed=0 AND j.hide_owner IS NOT 'closed_listing'
      ORDER BY t.id`).all(ELIGIBILITY_CONFLICT_CONFIRM_KEY_PREFIX) as Array<{
      taskId: number;
      applicationId: number;
      company: string;
      kind: string | null;
      parked: number;
      drafted: number;
      ready: number;
    }>;
    const byTask = new Map(rows.map((row) => [row.taskId, row]));
    const byKind = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.kind || row.kind === "other" || row.parked || row.drafted)
        continue;
      const group = byKind.get(row.kind) ?? [];
      group.push(row);
      byKind.set(row.kind, group);
    }
    return (id: number) => {
      const lead = byTask.get(id);
      if (!lead) return [];
      const group =
        lead.kind && !lead.parked ? byKind.get(lead.kind) : undefined;
      return [lead, ...(group ?? []).filter((row) => row.taskId !== id)];
    };
  }

  function withEligibilityChoice(
    task: NeedsYouTask,
    choices?: ReturnType<typeof eligibilityChoices>,
  ): NeedsYouTask {
    if (!isEligibilityConflictConfirmKey(task.key)) return task;
    const group = (choices ?? eligibilityChoices())(task.id);
    if (!group.length) return task;
    return {
      ...task,
      eligibilityContinuation: {
        applicationIds: group.map((row) => row.applicationId),
        companies: [...new Set(group.map((row) => row.company))],
        ready: group.filter((row) => row.ready).length,
      },
    };
  }

  function triage(): NeedsYouTriage {
    const tasks = openTasks();
    const choices = tasks.some((task) =>
      isEligibilityConflictConfirmKey(task.answer_key),
    )
      ? eligibilityChoices()
      : undefined;
    // One read for the entire Workbench. Keep drafts out of the question facts
    // supplied to Apply, including when the person reopens a parked card.
    const drafts = new Map(
      sql(`SELECT d.* FROM needs_you_drafts d JOIN needs_you t ON t.id=d.task_id
        WHERE t.resolved_at IS NULL AND t.kind='question'`)
        .all()
        .map((row) => [Number(row.task_id), readNeedsYouDraft(row)] as const),
    );
    const links = openLinks(undefined, true);
    const companiesByTask = taskLinkedCompanies(store);
    // Forms that will read the person's facts again before asking them.
    const due = applicationsDueForRecheck(store);
    const linksByTask = new Map<number, Link[]>();
    const openByApplication = new Map<number, Set<number>>();
    for (const link of links) {
      linksByTask.set(link.task_id, [
        ...(linksByTask.get(link.task_id) ?? []),
        link,
      ]);
      if (waitsOnItem(link))
        openByApplication.set(
          link.application_id,
          (openByApplication.get(link.application_id) ?? new Set()).add(
            link.task_id,
          ),
        );
    }
    const liveLinks = (ids: Iterable<number>) =>
      [...ids].flatMap((id) => (linksByTask.get(id) ?? []).filter(waitsOnItem));
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    // Earlier one-role answers to each question, shown with their own scope.
    const prior = priorDecisions.forQuestions(
      tasks
        .filter((task) => task.kind === "question" && task.source_id == null)
        .map((task) => ({
          ...task,
          fields: (linksByTask.get(task.id) ?? []).map((link) => ({
            company: link.company,
            options_json: link.field_options,
          })),
        })),
    );
    const priorFor = (ids: readonly number[]) => {
      const seen = new Set<number>();
      const list = ids
        .flatMap((id) => prior.get(id) ?? [])
        .filter((entry) => !seen.has(entry.taskId) && !!seen.add(entry.taskId))
        .sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt));
      return list.length ? { priorDecisions: list } : {};
    };
    // A shared answer can have different wording and options on each form.
    // Keep the actual question with its roles, without judging equivalence.
    const questionVersions = (lead: Task, fields: Link[]) => {
      if (lead.kind !== "question" || lead.input === "file") return {};
      const versions = new Map<
        string,
        {
          prompt: string;
          options: string[];
          ids: Set<number>;
        }
      >();
      for (const field of fields) {
        const task = taskById.get(field.task_id)!;
        const prompt = sanitizePromptForCompanies(
          field.field_prompt ?? task.prompt,
          companiesByTask.get(task.id) ?? [],
          [field.company],
        );
        const choices = field.field_options ?? task.options_json;
        if (
          fields.length === 1 &&
          prompt === lead.prompt &&
          choices === lead.options_json
        )
          return {};
        const key = JSON.stringify([prompt, choices]);
        let version = versions.get(key);
        if (!version) {
          version = {
            prompt,
            options: JSON.parse(choices) as string[],
            ids: new Set(),
          };
          versions.set(key, version);
        }
        version.ids.add(field.application_id);
      }
      if (
        !versions.size ||
        (versions.size === 1 &&
          versions.has(JSON.stringify([lead.prompt, lead.options_json])))
      )
        return {};
      return {
        versions: Array.from(versions.values(), ({ prompt, options, ids }) => ({
          prompt,
          options,
          applicationIds: [...ids],
        })),
      };
    };
    /** What else each waiting application still needs once `ids` are answered. */
    const companyByApplication = new Map(
      links.map((link) => [link.application_id, link.company] as const),
    );
    const alsoWaitingOn = (
      waiting: Iterable<number>,
      ids: ReadonlySet<number>,
    ): NeedsYouAlsoWaiting[] =>
      [...new Set(waiting)].flatMap((applicationId) => {
        const appCompany = companyByApplication.get(applicationId);
        const items = [...(openByApplication.get(applicationId) ?? [])]
          .filter((id) => !ids.has(id))
          .sort((a, b) => a - b)
          .flatMap((id) => {
            const other = taskById.get(id);
            return other
              ? [
                  {
                    id,
                    kind: other.kind,
                    prompt: sanitizePromptForCompanies(
                      other.prompt,
                      companiesByTask.get(other.id) ?? [],
                      appCompany ? [appCompany] : [],
                    ),
                  },
                ]
              : [];
          });
        return items.length ? [{ applicationId, items }] : [];
      });
    /** Every posting behind the item closed (an item with none is not "closed"). */
    const closedItem = (ids: readonly number[]) => {
      const all = ids.flatMap((id) => linksByTask.get(id) ?? []);
      return all.length > 0 && all.every(isClosedPosting);
    };
    const item = (task: Task, bucket: NeedsYouBucket): NeedsYouTriageItem => {
      const all = linksByTask.get(task.id) ?? [];
      const live = all.filter(waitsOnItem);
      const checkable =
        task.kind !== "question" && task.source_id == null && !task.blocked_url;
      const failedChecks = checkable
        ? [
            ...new Map(
              live
                .filter((link) => link.state === "failed")
                .map(
                  (link) =>
                    [
                      link.application_id,
                      {
                        id: link.application_id,
                        jobId: link.job_id,
                        reason: link.error,
                      },
                    ] as const,
                ),
            ).values(),
          ]
        : [];
      const accessCheck = !checkable
        ? undefined
        : live.some((link) => link.state === "running")
          ? "checking"
          : live.some(
                (link) =>
                  link.state === "queued" ||
                  (link.state === "needs_you" && link.access_recheck === 2),
              )
            ? "queued"
            : undefined;
      const waitingIds = new Set(live.map((link) => link.application_id));
      const alsoWaiting = alsoWaitingOn(waitingIds, new Set([task.id]));
      const rechecking =
        task.kind === "question" &&
        task.input !== "file" &&
        waitingIds.size > 0 &&
        [...waitingIds].every((id) => due.has(id));
      const liveCompanies = rankCompanies(live.length ? live : all);
      const displayPrompt = sanitizePromptForCompanies(
        task.prompt,
        companiesByTask.get(task.id) ?? [],
        liveCompanies,
        live.map((link) => link.field_prompt),
      );
      const displayTask =
        displayPrompt === task.prompt
          ? task
          : { ...task, prompt: displayPrompt };
      return {
        task: withEligibilityChoice(deps.toTask(displayTask), choices),
        ...questionVersions(displayTask, live),
        ...priorFor([task.id]),
        ...(drafts.has(task.id) ? { draft: drafts.get(task.id) } : {}),
        ...(accessCheck ? { accessCheck } : {}),
        ...(rechecking ? { rechecking: true as const } : {}),
        ...(failedChecks.length ? { failedChecks } : {}),
        bucket,
        waiting: waitingIds.size,
        companies: liveCompanies,
        applications: waitingApplications(live),
        ...(alsoWaiting.length ? { alsoWaiting } : {}),
        closed: closedItem([task.id]),
        antiBot: task.kind === "captcha" || Boolean(task.blocked_url),
      };
    };

    const { open, cards } = answerCards(
      tasks,
      (id) => !!drafts.get(id)?.answer.trim(),
      deps,
      companiesByTask,
    );

    const parked: NeedsYouTriageItem[] = [];
    const writeUpload: NeedsYouTriageItem[] = [];
    const answerOnce: NeedsYouAnswerGroup[] = [];
    for (const members of cards) {
      const lead = members[0]!;
      const companies = rankCompanies(liveLinks(members.map((m) => m.id)));
      const linked = members.some(
        (m) =>
          m.answer_scope === "global" ||
          m.fact_key ||
          m.profile_target ||
          m.same_as_task_id,
      );
      // A lone free-text question for one employer is that employer's to
      // answer; anything linked, structured or asked more widely is a fact.
      const fact =
        !!deps.toTask(lead).askReason?.eligibilityContext ||
        linked ||
        deps.inputOf(lead) !== "text" ||
        members.length > 1 ||
        companies.length > 1;
      const active = members.filter((m) => !m.parked_at);
      for (const m of members)
        if (m.parked_at)
          parked.push(item(m, fact ? "answer_once" : "write_upload"));
      if (!active.length) continue;
      if (!fact) {
        writeUpload.push(item(lead, "write_upload"));
        continue;
      }
      const ids = new Set(active.map((m) => m.id));
      const live = liveLinks(ids);
      const waiting = new Set(live.map((link) => link.application_id));
      const alsoWaiting = alsoWaitingOn(waiting, ids);
      const head = active[0]!;
      const directKey = answerGroupKey(head, deps, companiesByTask);
      const linkedIds = new Set(
        active
          .filter(
            (task) => answerGroupKey(task, deps, companiesByTask) !== directKey,
          )
          .map((task) => task.id),
      );
      const rechecks = new Set(
        live
          .filter((link) => linkedIds.has(link.task_id))
          .map((link) => link.application_id),
      );
      const held = new Set(alsoWaiting.map((role) => role.applicationId));
      for (const id of rechecks) held.add(id);
      const unlocks = waiting.size - held.size;
      const headInput = deps.inputOf(head) as NeedsYouTask["input"];
      const headEligibility = deps.toTask(head).askReason?.eligibilityContext;
      const profileTarget = active
        .map((m) => ProfileAnswerTargetSchema.safeParse(m.profile_target).data)
        .find(
          (candidate): candidate is ProfileAnswerTarget =>
            candidate !== undefined &&
            profileTargetFitsInput(candidate, headInput) &&
            !(
              headEligibility &&
              candidate === "workEligibility.requiresVisaSponsorship"
            ),
        );
      // Only the asking model says a fact is the person's everywhere (its
      // scope, canonical fact or Profile field). Wording, choices or how many
      // companies ask never do: an unlabeled answer starts on its employer.
      // An employer-named prompt waiting on that employer also defaults to
      // employer scope so employer-specific framing does not leak globally.
      const cardCompanies = rankCompanies(live);
      const allCardLinkedCompanies = [
        ...new Set(active.flatMap((m) => companiesByTask.get(m.id) ?? [])),
      ];
      const headDisplayPrompt = sanitizePromptForCompanies(
        head.prompt,
        allCardLinkedCompanies,
        cardCompanies,
        [
          ...live.map((link) => link.field_prompt),
          ...active.slice(1).map((m) => m.prompt),
        ],
      );
      const displayHead =
        headDisplayPrompt === head.prompt
          ? head
          : { ...head, prompt: headDisplayPrompt };
      const headNamesSingleEmployer =
        namedEmployersInPrompt(headDisplayPrompt, allCardLinkedCompanies).keys
          .size > 0;
      const declared = active.find((m) => m.answer_scope)?.answer_scope as
        | NeedsYouAnswerScope
        | undefined;
      const suggestedScope: NeedsYouAnswerScope = headNamesSingleEmployer
        ? "employer"
        : (declared ??
          (profileTarget || active.some((m) => m.fact_key)
            ? "global"
            : "employer"));
      const askedBy = liveLinks([head.id])[0]?.company;
      answerOnce.push({
        key: `group:${head.id}`,
        taskIds: active.map((m) => m.id),
        lead: deps.toTask(displayHead),
        ...questionVersions(displayHead, live),
        ...priorFor(active.map((m) => m.id)),
        ...(drafts.has(head.id) ? { draft: drafts.get(head.id) } : {}),
        unlocks,
        ...(rechecks.size ? { linkedRechecks: rechecks.size } : {}),
        waiting: waiting.size,
        companies: cardCompanies,
        applications: waitingApplications(live),
        ...(alsoWaiting.length ? { alsoWaiting } : {}),
        suggestedScope,
        ...(suggestedScope === "employer" && askedBy !== undefined
          ? {
              suggestedApplicationIds: waitingApplications(live)
                .filter((role) => role.company === askedBy)
                .map((role) => role.id),
            }
          : {}),
        ...(profileTarget ? { profileTarget } : {}),
        ...(waiting.size && [...waiting].every((id) => due.has(id))
          ? { rechecking: true }
          : {}),
        closed: closedItem([...ids]),
        oldestOpenedAt: toIso(Math.min(...active.map((m) => m.opened_at))),
        newestOpenedAt: toIso(Math.max(...active.map((m) => m.opened_at))),
      });
    }
    // A card every waiting form is about to re-read with newer answers comes
    // after the ones only the person can settle.
    answerOnce.sort(
      (a, b) =>
        Number(!!a.rechecking) - Number(!!b.rechecking) ||
        b.unlocks - a.unlocks ||
        b.waiting - a.waiting ||
        a.taskIds[0]! - b.taskIds[0]!,
    );

    const pages = new Map<string, NeedsYouPageGroup>();
    for (const task of tasks) {
      if (open.has(task.id)) continue;
      const isQuestion = task.kind === "question" && task.source_id == null;
      const bucket: NeedsYouBucket = isQuestion ? "write_upload" : "on_page";
      const entry = item(task, bucket);
      if (task.parked_at) {
        parked.push(entry);
        continue;
      }
      if (isQuestion) {
        writeUpload.push(entry);
        continue;
      }
      let key: string;
      let label: string;
      if (task.source_id != null) {
        let host = task.source_url ?? "";
        try {
          host = new URL(host).hostname.replace(/^www\./u, "");
        } catch {
          /* Keep the stored text. */
        }
        key = `site:${host}`;
        label = host || (task.source_label ?? "Job site");
      } else {
        const company = entry.companies[0] ?? "";
        key = `employer:${normalizeEmployerKey(company) ?? company}`;
        label = company || "Other steps";
      }
      const group = pages.get(key) ?? { key, label, waiting: 0, items: [] };
      group.items.push(entry);
      pages.set(key, group);
    }
    for (const group of pages.values())
      group.waiting = new Set(
        liveLinks(group.items.map((entry) => entry.task.id)).map(
          (link) => link.application_id,
        ),
      ).size;
    const onPage = [...pages.values()].sort(
      (a, b) =>
        b.waiting - a.waiting || a.items[0]!.task.id - b.items[0]!.task.id,
    );
    writeUpload.sort((a, b) => b.waiting - a.waiting || a.task.id - b.task.id);
    parked.sort((a, b) => a.task.id - b.task.id);
    const progress = answerProgress();
    const singles = new Set([
      ...answerOnce
        .filter((group) => group.taskIds.length === 1)
        .map((group) => group.lead.id),
      ...writeUpload.map((item) => item.task.id),
    ]);
    const related = relatedChoices(
      store,
      tasks.filter((t) => singles.has(t.id)),
      links.filter(waitsOnItem),
      (id) => !!drafts.get(id)?.answer.trim(),
    );
    return NEEDS_YOU_TRIAGE_COMMANDS.needs_you_triage.output.parse({
      ...(related.length ? { relatedChoices: related } : {}),
      ...(progress.length ? { answerProgress: progress } : {}),
      answerOnce,
      onPage,
      writeUpload,
      parked,
      total: tasks.length,
    });
  }

  type Journal = ReturnType<typeof journal.begin>;
  /** The items, their waiting applications, links and drafts, before a change. */
  function captureTasks(entry: Journal, ids: readonly number[]) {
    if (!ids.length) return;
    const list = JSON.stringify([...new Set(ids)]);
    entry.captureWhere("needs_you", "id IN (SELECT value FROM json_each(?))", [
      list,
    ]);
    entry.captureWhere(
      "needs_you_drafts",
      "task_id IN (SELECT value FROM json_each(?))",
      [list],
    );
    entry.captureWhere(
      "application_instructions",
      "application_id IN (SELECT application_id FROM application_needs_you WHERE task_id IN (SELECT value FROM json_each(?)))",
      [list],
    );
    entry.captureWhere(
      "applications",
      "id IN (SELECT application_id FROM application_needs_you WHERE task_id IN (SELECT value FROM json_each(?)))",
      [list],
    );
  }
  function captureAnswers(entry: Journal, key: string, country: string) {
    entry.captureWhere("form_answers", "answer_key = ? AND country = ?", [
      key,
      country,
    ]);
  }

  /** Writes the answer to the typed Profile field, or adds it as a standing fact. */
  function saveToProfile(
    entry: Journal,
    lead: Task,
    answer: string,
    target: ProfileAnswerTarget | undefined,
  ) {
    entry.capture("profile", { id: 1 });
    const profile = createProfileStore(store);
    const kind = target ? PROFILE_ANSWER_TARGETS[target].value : "list";
    if (target && kind !== "list") {
      let value: string | number | boolean;
      if (kind === "boolean") {
        const lower = answer.trim().toLowerCase();
        if (lower !== "yes" && lower !== "no")
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes Yes or No.`,
          );
        value = lower === "yes";
      } else if (kind === "number") {
        value = Number(answer);
        if (!Number.isInteger(value) || value < 0)
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes a whole number.`,
          );
      } else value = answer;
      profile.patch({ fields: { [target]: value } as ProfileFields });
      return;
    }
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const linkedCompanies =
      taskLinkedCompanies(store, [lead.id]).get(lead.id) ?? [];
    const safeLeadPrompt = sanitizePromptForCompanies(
      lead.prompt,
      linkedCompanies,
      [],
    );
    const baseQuestion =
      cleanFormQuestionPrompt(safeLeadPrompt) || safeLeadPrompt;
    const country =
      deps.toTask(lead).askReason?.eligibilityContext?.country || lead.country;
    const question =
      country && !baseQuestion.includes(`(${country})`)
        ? `${baseQuestion} (${country})`
        : baseQuestion;
    let shown = answer;
    if (deps.inputOf(lead) === "multi_choice")
      try {
        shown = (JSON.parse(answer) as string[]).join(", ");
      } catch {
        /* Stored as given. */
      }
    const fact = `${question}: ${shown}`;
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    // One line per question: a newer answer replaces the older one.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter((line) => !line.startsWith(`${question}: `)),
          fact,
        ],
      },
    });
  }

  /**
   * Keeps an answer the asking model never labeled as the person's everywhere
   * as a Profile fact that names where it was given: the employer, the roles,
   * the question's own words and choices. Each later form's model reads it and
   * decides whether it is equally true there; no code reuses it elsewhere.
   */
  function saveEmployerFact(
    entry: Journal,
    lead: Task,
    answer: string,
    roles: readonly { company: string; title: string }[],
  ) {
    const company = roles[0]?.company.trim();
    if (!company) return;
    entry.capture("profile", { id: 1 });
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const question = cleanFormQuestionPrompt(lead.prompt) || lead.prompt;
    const titles = [...new Set(roles.map((role) => role.title.trim()))]
      .filter(Boolean)
      .join("; ");
    const where = `Asked by ${company}${titles ? ` for ${titles}` : ""}: "${question}"`;
    const options = JSON.parse(lead.options_json) as string[];
    let shown = answer;
    if (deps.inputOf(lead) === "multi_choice")
      try {
        shown = (JSON.parse(answer) as string[]).join(", ");
      } catch {
        /* Stored as given. */
      }
    const fact = `${where}${options.length ? ` (choices: ${options.join(" | ")})` : ""} — answered: ${shown}`;
    const profile = createProfileStore(store);
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    // One line per question and employer: a newer answer replaces the older.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter((line) => !line.startsWith(where)),
          fact,
        ],
      },
    });
  }

  /**
   * Open reusable questions in the exact same Answer-once group as any seed,
   * excluding seeds themselves, parked items, and items with active drafts.
   * Uses the same canonical `answerGroupKey()` as `answerCards()`, so reuse
   * preview, single save, bulk save, assistant, and decline agree without
   * transitive chaining across formats or `same_as_task_id`. A card may also
   * show questions the asking models linked; those only wake for recheck.
   */
  function sameAnswerGroupSiblings(seeds: readonly Task[]): Task[] {
    const reusableSeeds = seeds.filter(isSharedQuestion);
    if (!reusableSeeds.length) return [];
    const seedIds = new Set(seeds.map((task) => task.id));
    const candidates = sql(`SELECT t.*, s.id AS source_id FROM needs_you t
      LEFT JOIN source_needs_you sn ON sn.task_id = t.id
      LEFT JOIN job_sites s ON s.id = sn.source_id
      WHERE t.kind = 'question' AND t.input <> 'file'
        AND s.id IS NULL
        AND ${SHARED_ANSWER_TARGET}
        AND COALESCE(t.answer_scope, '') <> 'employer'
        AND t.resolved_at IS NULL
        AND t.id NOT IN (SELECT value FROM json_each(?))
      ORDER BY t.id`).all(JSON.stringify([...seedIds])) as Task[];
    const reusableCandidates = candidates.filter(
      (task) => !perApplicationTask(task),
    );
    if (!reusableCandidates.length) return [];
    const companiesByTask = taskLinkedCompanies(store, [
      ...reusableSeeds.map((task) => task.id),
      ...reusableCandidates.map((task) => task.id),
    ]);
    const keyOf = (task: Task) => answerGroupKey(task, deps, companiesByTask);
    const seedKeys = new Set(reusableSeeds.map(keyOf));
    return reusableCandidates.filter((candidate) =>
      seedKeys.has(keyOf(candidate)),
    );
  }

  /**
   * Open questions directly linked (1-hop, non-transitive) to any seed for
   * recheck, within the same country and compatible employer-prompt scope.
   * Never resolves or copies answers; only wakes waiting forms so their model
   * reads the person's actual saved answer and decides.
   */
  function linkedForRecheck(ids: readonly number[]): Task[] {
    if (!ids.length) return [];
    const candidates = sql(`WITH
      open AS (SELECT t.*, ${EFFECTIVE_COUNTRY} AS effective FROM needs_you t
        WHERE t.kind = 'question' AND t.input <> 'file'
          AND COALESCE(t.answer_scope, '') <> 'employer'
          AND t.resolved_at IS NULL),
      seed AS (SELECT t.*, ${EFFECTIVE_COUNTRY} AS effective FROM needs_you t
        WHERE t.id IN (SELECT value FROM json_each(?)))
      SELECT DISTINCT o.*
      FROM open o
      JOIN seed s ON o.effective = s.effective AND (
        (s.fact_key IS NOT NULL AND s.fact_key = o.fact_key)
        OR (s.profile_target IS NOT NULL AND s.profile_target <> ? AND s.profile_target = o.profile_target)
        OR o.same_as_task_id = s.id
        OR s.same_as_task_id = o.id
      )
      WHERE o.id NOT IN (SELECT id FROM seed)
      ORDER BY o.id`).all(JSON.stringify(ids), STANDING_FACTS) as Task[];
    if (!candidates.length) return [];
    const allIds = [...new Set([...ids, ...candidates.map((t) => t.id)])];
    const companiesByTask = taskLinkedCompanies(store, allIds);
    const seedTasks = ids
      .map((id) => deps.get(id))
      .filter((task): task is Task => Boolean(task));
    const seedEmployerKeys = new Set(
      ids.flatMap((id) =>
        (companiesByTask.get(id) ?? [])
          .map((company) => promptEmployerKey(company))
          .filter((key): key is string => Boolean(key)),
      ),
    );
    const seedNamedKeys = new Set(
      seedTasks.flatMap((task) => [
        ...namedEmployersInPrompt(
          task.prompt,
          companiesByTask.get(task.id) ?? [],
        ).keys,
      ]),
    );
    return candidates.filter((candidate) => {
      const candidateCompanies = companiesByTask.get(candidate.id) ?? [];
      const candidateEmployerKeys = new Set(
        candidateCompanies
          .map((company) => promptEmployerKey(company))
          .filter((key): key is string => Boolean(key)),
      );
      const candidateNamed = namedEmployersInPrompt(
        candidate.prompt,
        candidateCompanies,
      );
      if (seedNamedKeys.size > 0) {
        if (
          candidateEmployerKeys.size === 0 ||
          [...candidateEmployerKeys].some((key) => !seedNamedKeys.has(key))
        ) {
          return false;
        }
      }
      if (candidateNamed.keys.size > 0) {
        if (
          seedEmployerKeys.size === 0 ||
          [...seedEmployerKeys].some((key) => !candidateNamed.keys.has(key))
        ) {
          return false;
        }
      }
      return true;
    });
  }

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
    keys: Iterable<{ answer_key: string; country: string }>,
    taskIds: readonly number[] = [],
    siteOrigin = "",
    options: { crossSiteExactKey?: boolean } = {},
  ) {
    const exactSiteOrigin = options.crossSiteExactKey ? "" : siteOrigin;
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
      siteOrigin && options.crossSiteExactKey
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
    const exactIds = options.crossSiteExactKey ? directIds : [];
    const scopedIds = [
      ...taskIds,
      ...(options.crossSiteExactKey ? [] : directIds),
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

  // Forget follows the saved row that resolved each field, even across
  // different question keys. Keep that link when site rows are merged.
  function remapAnswerSources(
    entry: Journal | null,
    replacements: Map<number, number>,
  ) {
    if (!replacements.size) return;
    const links = sql(`SELECT application_id, field_key,
        json_extract(question_context_json, '$.resolvedByAnswerId') AS source
      FROM application_needs_you WHERE json_extract(question_context_json, '$.resolvedByAnswerId')
        IN (SELECT value FROM json_each(?))`).all(
      JSON.stringify([...replacements.keys()]),
    ) as { application_id: number; field_key: string; source: number }[];
    const update = sql(`UPDATE application_needs_you SET question_context_json =
      json_set(question_context_json, '$.resolvedByAnswerId', ?)
      WHERE application_id = ? AND field_key = ?`);
    for (const { application_id, field_key, source } of links) {
      entry?.capture("application_needs_you", { application_id, field_key });
      update.run(replacements.get(source)!, application_id, field_key);
    }
  }

  function writeReusableAnswer(
    entry: Journal | null,
    questionKey: string,
    country: string,
    question: Pick<NeedsYouTask, "prompt" | "input" | "options" | "askReason"> &
      Partial<Pick<NeedsYouTask, "factKey">>,
    answer: string,
    // Only an explicit every-site save replaces the existing site copies.
    siteOrigin?: string,
  ) {
    // Identical wording can ask two facts the asking models told apart, such
    // as expected pay in EUR and in USD. An answer to the second fact is kept
    // beside the first, never written over it. Once kept there it stays
    // there, even after the first fact's row is forgotten: writing it back
    // to the plain key would leave two rows for one fact.
    let key = questionKey;
    if (question.factKey) {
      const factKeyed = `${questionKey}#fact:${question.factKey}`;
      const factOf = (answerKey: string) =>
        sql(
          "SELECT fact_key FROM form_answers WHERE answer_key=? AND country=? AND site_origin=?",
        ).get(answerKey, country, siteOrigin ?? "") as
          | { fact_key: string | null }
          | undefined;
      const plain = factOf(questionKey);
      if (
        plain?.fact_key !== question.factKey &&
        (plain?.fact_key || factOf(factKeyed))
      )
        key = factKeyed;
    }
    if (entry) captureAnswers(entry, key, country);
    const eligibility = question.askReason?.eligibilityContext;
    const replaced =
      siteOrigin === undefined ? deps.forgetSiteAnswers(key, country) : [];
    const id = deps.writeAnswer({
      key,
      scope: { country, siteOrigin: siteOrigin ?? "" },
      prompt: question.prompt,
      input: question.input,
      options: question.options,
      answer,
      ...(eligibility
        ? {
            kind: eligibility.kind,
            proofEntryIds: [
              `eligibility:${eligibility.fingerprint}`,
              ...(eligibility.legacyAnswerId
                ? [`legacy_form_answer:${eligibility.legacyAnswerId}`]
                : []),
            ],
          }
        : {}),
    });
    // The fact the asking model named travels with the answer, so a later
    // form reads its conditions (currency, period, tax basis) and not just
    // the lead's wording. A later save without a name keeps the earlier one.
    if (question.factKey)
      sql("UPDATE form_answers SET fact_key=? WHERE id=?").run(
        question.factKey,
        id,
      );
    if (replaced.length)
      remapAnswerSources(entry, new Map(replaced.map((oldId) => [oldId, id])));
    return id;
  }

  /** A single item keeps its own site and exact reuse rules. Record each
   * match as it resolves so one Undo also restores its queue and draft. */
  function answerQuestion(
    task: Task,
    answer: string,
    remember: boolean,
    entry: Journal | null = null,
  ) {
    const question = deps.toTask(task);
    const country = reusableAnswerCountry(question);
    const reuse =
      remember && task.answer_scope !== "employer" && country !== null;
    const eligibility = question.askReason?.eligibilityContext;
    let resolved = 0;
    const recipients: Link[] = [];
    let answerId: number | undefined;
    const resolve: NeedsYouBulkDeps["resolve"] = (row, text, origin) => {
      if (entry) {
        captureTasks(entry, [row.id]);
        recipients.push(...openLinks([row.id]).filter(waitsOnItem));
      }
      resolved++;
      return deps.resolve(row, text, origin, answerId);
    };
    if (reuse) {
      entry?.capture("application_facts_revision", { id: 1 });
      answerId = writeReusableAnswer(
        entry,
        task.answer_key,
        country,
        question,
        answer,
        task.site_origin,
      );
    }
    let queued = resolve(task, answer);
    if (reuse) queued += deps.resolveExactMatches(task, answer, resolve);
    const rechecking = reuse
      ? recheckLinked(
          entry,
          [{ ...task, country }],
          [task.id],
          task.site_origin,
          {
            crossSiteExactKey: !eligibility,
          },
        )
      : 0;
    return {
      resolved,
      queued,
      rechecking,
      recipients: waitingApplications(recipients),
    };
  }

  /**
   * Card members joined to the answered question only through the asking
   * models' links (`same_as_task_id`, or one `fact_key` in another control),
   * not by the same question. Their form's model reads the answer on recheck
   * and fits it to its own field; it is never copied into theirs.
   */
  function linkedOnly(lead: Task, members: readonly Task[]) {
    const others = members.filter((task) => task.id !== lead.id);
    if (!others.length) return [];
    const companies = taskLinkedCompanies(store, [
      lead.id,
      ...others.map((task) => task.id),
    ]);
    // The person may explicitly select several separate cards. Only
    // different formats *within* a card need a model recheck. Preserve
    // the chosen representative of each card, including an edited lead.
    const selected = [lead, ...others];
    const { cards } = answerCards(selected, () => false, deps, companies);
    return cards.flatMap((card) => {
      if (card.length < 2) return [];
      const first = selected.find((task) => card.includes(task))!;
      const key = answerGroupKey(first, deps, companies);
      return card.filter(
        (task) => answerGroupKey(task, deps, companies) !== key,
      );
    });
  }

  function fitAnswers(tasks: Task[], answer: string, leftOpen: number[] = []) {
    const fitted = new Map<number, string>();
    for (const task of tasks)
      try {
        fitted.set(task.id, deps.validateAnswer(task, answer));
      } catch {
        leftOpen.push(task.id);
      }
    return fitted;
  }

  /** Read the current recipients using the same matches as Save. The editor
   * never passes the preview back as instructions to change another role. */
  function previewAnswerReuse({
    taskIds,
    answer,
    answerScope,
  }: NeedsYouTriageCommandInput<"preview_answer_reuse">) {
    const chosen = [...new Set(taskIds)]
      .map(deps.get)
      .filter(
        (row): row is Task =>
          !!row && row.kind === "question" && row.resolved_at === null,
      );
    const lead = chosen[0];
    if (!lead || lead.id !== taskIds[0]) return [];
    let validated: string;
    try {
      validated = deps.validateAnswer(lead, answer);
    } catch {
      return [];
    }
    const others: number[] = [];
    if (answerScope === "global") {
      const siblings = chosen.slice(1);
      const tasks = [...siblings, ...sameAnswerGroupSiblings(chosen)];
      const linkedMembers = linkedOnly(lead, tasks);
      others.push(
        ...fitAnswers(
          tasks.filter((task) => !linkedMembers.includes(task)),
          validated,
        ).keys(),
      );
    } else {
      deps.resolveExactMatches(lead, validated, (row) => {
        if (row.id !== lead.id) others.push(row.id);
        return 0;
      });
    }
    return others.length
      ? waitingApplications(openLinks(others).filter(waitsOnItem))
      : [];
  }

  function answerReviewedQuestions(
    input: NeedsYouTriageCommandInput<"answer_reviewed_questions">,
  ): NeedsYouTriageCommandOutput<"answer_reviewed_questions"> {
    const { answers } =
      NEEDS_YOU_TRIAGE_COMMANDS.answer_reviewed_questions.input.parse(input);
    return store.transaction(() => {
      const waiting = new Map(
        waitingQuestions(answers.map(({ question }) => question.taskId)).map(
          (row) => [waitingQuestionKey(row), row],
        ),
      );
      const journalEntry = journal.begin();
      const saved: string[] = [];
      const changed: string[] = [];
      let queued = 0;
      for (const {
        question,
        answer,
        draftRevision,
        alsoFor = [],
        saveForFuture,
      } of answers) {
        const key = waitingQuestionKey(question);
        const row = waiting.get(key);
        // Suggestions cannot consume drafts. Only the editor of the original
        // role can explicitly include other recipients when it saves.
        const ownsDraft =
          draftRevision !== undefined &&
          row?.hasDraft &&
          matchesRoleDraft(row, answer, draftRevision);
        if (
          !row ||
          ((row.hasDraft || draftRevision !== undefined) && !ownsDraft) ||
          !sameWaitingQuestion(
            ownsDraft ? { ...question, hasDraft: true } : question,
            row,
          )
        ) {
          changed.push(key);
          continue;
        }
        const recipients = new Map([[key, row]]);
        for (const shown of alsoFor) {
          const recipientKey = waitingQuestionKey(shown);
          const live = waiting.get(recipientKey);
          if (
            !ownsDraft ||
            !live ||
            live.taskId !== row.taskId ||
            !sameWaitingQuestion({ ...shown, hasDraft: true }, live)
          )
            break;
          recipients.set(recipientKey, live);
        }
        // A changed form must not take the draft away from its editor or
        // move it to a newly arrived role in the same employer's group.
        if (recipients.size !== 1 + alsoFor.length) {
          changed.push(key);
          continue;
        }
        // Remember exactly the reviewed wording, options and country. The
        // broad answerGroup path also resolves linked tasks, which may include
        // roles the person hasn't selected in this editor.
        const remember = saveForFuture && deps.get(row.taskId);
        const country = reusableAnswerCountry(row);
        if (saveForFuture && (!ownsDraft || !remember || country === null)) {
          changed.push(key);
          continue;
        }
        for (const [recipientKey, recipient] of recipients) {
          waiting.delete(recipientKey);
          const result = answerGroup(
            {
              taskIds: [row.taskId],
              applicationIds: [recipient.applicationId],
              answerScope: "employer",
              answer,
              ...(recipientKey === key && draftRevision !== undefined
                ? { draftRevision }
                : {}),
            },
            { entry: journalEntry, recipientKey },
          );
          queued += result.queued;
          saved.push(recipientKey);
        }
        if (remember && country !== null) {
          journalEntry.capture("application_facts_revision", { id: 1 });
          writeReusableAnswer(
            journalEntry,
            remember.answer_key,
            country,
            row,
            answer,
          );
        }
      }
      return {
        saved,
        changed,
        queued,
        undoId: journalEntry.finish("reviewed_answers"),
      };
    });
  }

  function matchesRoleDraft(
    row: WaitingQuestion,
    answer: string,
    revision: number,
  ) {
    const saved = sql(
      "SELECT * FROM needs_you_drafts WHERE task_id=? AND revision=?",
    ).get(row.taskId, revision);
    if (!saved) return false;
    const draft = readNeedsYouDraft(saved);
    return draft.answer.trim() === answer && isRoleAnswerDraft(draft, row);
  }

  function answerGroup(
    input: NeedsYouTriageCommandInput<"answer_needs_you_group">,
    batch?: { entry: Journal; recipientKey: string },
  ): NeedsYouTriageCommandOutput<"answer_needs_you_group"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.answer_needs_you_group.input.parse(input);
    if (value.answerScope === "global" && value.applicationIds)
      throw new Error(
        "Choose company or role only to answer selected applications.",
      );
    return store.transaction(() => {
      // The facts waiting forms hold before this answer, for their review.
      ensureFactsSnapshot(store);
      const chosen = [...new Set(value.taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task && task.kind === "question" && task.resolved_at === null,
        );
      const lead = chosen[0];
      if (!lead)
        throw new Error("These questions were already answered or closed.");
      if (value.draftRevision !== undefined) {
        const draft = sql(
          "SELECT revision FROM needs_you_drafts WHERE task_id=?",
        ).get(lead.id);
        const editedSibling =
          sql(`SELECT 1 FROM needs_you_drafts WHERE task_id IN
          (SELECT value FROM json_each(?)) AND task_id<>? AND trim(answer)<>'' LIMIT 1`).get(
            JSON.stringify(value.taskIds),
            lead.id,
          );
        if (
          lead.id !== value.taskIds[0] ||
          (draft?.revision ?? 0) !== value.draftRevision ||
          editedSibling
        )
          throw new Error(
            "This question changed in another window. Reopen Needs you to review the saved draft.",
          );
      }
      // Refuses an answer that does not fit the question shown.
      let answer: string;
      try {
        answer = deps.validateAnswer(lead, value.answer);
      } catch (error) {
        // Electron forwards the message only. Identify the failed review row
        // without putting the person's answer or the form text in the error.
        if (
          batch &&
          error instanceof Error &&
          error.message === "Choose a valid answer for this question."
        )
          throw new Error(
            `Choose a valid answer for reviewed question ${batch.recipientKey}.`,
            { cause: error },
          );
        throw error;
      }
      const entry = batch?.entry ?? journal.begin();
      const leftOpen: number[] = [];
      let resolved = 0;
      let queued = 0;
      let rechecking = 0;
      let savedToProfile = false;

      if (isEligibilityConflictConfirmKey(lead.answer_key)) {
        const live = openLinks([lead.id]).filter(waitsOnItem);
        const waitingIds = [
          ...new Set(live.map((link) => link.application_id)),
        ];
        const primaryAppId = value.applicationIds?.[0] ?? waitingIds[0];
        if (!primaryAppId || !waitingIds.includes(primaryAppId)) {
          throw new Error(
            "This application is no longer waiting for confirmation.",
          );
        }
        entry.capture("applications", { id: primaryAppId });
        entry.capture("needs_you", { id: lead.id });
        entry.capture("needs_you_drafts", { task_id: lead.id });
        if (answer === ELIGIBILITY_CONFLICT_SKIP_ANSWER) {
          const now = Date.now();
          const appMeta = sql(
            `SELECT j.company FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
          ).get(primaryAppId) as { company: string } | undefined;
          const requirement =
            deps.toTask(lead).askReason?.eligibilityConflict?.requirement;
          const skipDetail = [
            "You skipped this job. Nestor didn’t send an application.",
            ...(requirement ? [requirement] : []),
          ].join(" ");
          entry.captureWhere("application_needs_you", "application_id = ?", [
            primaryAppId,
          ]);
          sql(
            `UPDATE applications
             SET state = 'stopped', disposition = 'skipped', error = ?,
                 updated_at = ?, answer_recheck_at = NULL
             WHERE id = ? AND state = 'needs_you'`,
          ).run(skipDetail, now, primaryAppId);
          sql("DELETE FROM application_needs_you WHERE application_id = ?").run(
            primaryAppId,
          );
          sql(
            "UPDATE needs_you SET resolved_at = ?, answer = ? WHERE id = ?",
          ).run(now, answer, lead.id);
          sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(lead.id);
          if (appMeta?.company) invalidateEmployerFits(store, appMeta.company);
          resolved = 1;
          deps.changed();
          return {
            ...result(),
            undoId: batch ? null : entry.finish("eligibility_confirm"),
          };
        }

        if (answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER) {
          // Use the set displayed on the button. A later arrival must not
          // silently enlarge it, and work already handled stays handled.
          const displayed =
            value.applicationIds && new Set(value.applicationIds);
          const picks = eligibilityChoices()(lead.id).filter(
            (row) => !displayed || displayed.has(row.applicationId),
          );
          if (!picks.some((row) => row.applicationId === primaryAppId)) {
            throw new Error(
              "This application is no longer waiting for confirmation.",
            );
          }
          const hasSettingsRow = Boolean(
            sql("SELECT 1 FROM profile_settings WHERE id = 1").get(),
          );
          if (!hasSettingsRow) {
            // Seed full new-profile defaults (including browserPermissions,
            // salaryDisclosure and defaultPreApprovedDeclarations) before
            // patching eligibilityConflictBehavior so an initial store never
            // ends up with NULL columns or an empty declarations list.
            createPreferencesStore(store);
          }
          entry.capture("profile_settings", { id: 1 });
          sql(
            `UPDATE profile_settings
             SET ai_behavior_applying_eligibility_conflict_behavior = 'always_apply'
             WHERE id = 1`,
          ).run();
          for (const pick of picks) {
            const task = pick.taskId === lead.id ? lead : deps.get(pick.taskId);
            if (!task) continue;
            entry.capture("applications", { id: pick.applicationId });
            entry.capture("needs_you", { id: pick.taskId });
            entry.capture("needs_you_drafts", { task_id: pick.taskId });
            sql(
              "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
            ).run(pick.applicationId);
            queued += deps.resolve(task, answer);
            resolved++;
          }
          store.notify({
            cause: "settings",
            stages: [],
            ids: [],
            searchId: null,
          });
          deps.changed();
          return {
            ...result(),
            undoId: batch ? null : entry.finish("eligibility_confirm"),
          };
        }

        // Apply anyway (this job): belongs strictly to this application.
        sql(
          "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
        ).run(primaryAppId);
        queued += deps.resolve(lead, answer);
        resolved = 1;
        deps.changed();
        return {
          ...result(),
          undoId: batch ? null : entry.finish("eligibility_confirm"),
        };
      }

      if (value.answerScope === "listed" || value.answerScope === "remember") {
        // A role can join the same question between opening it and Save.
        // Never enlarge the displayed set for a listed-only answer.
        if (value.answerScope === "listed") {
          const listed = new Set(value.applicationIds);
          if (
            openLinks([lead.id]).some(
              (link) =>
                (link.state === "needs_you" || link.state === "failed") &&
                !listed.has(link.application_id),
            )
          )
            throw new Error(
              "The waiting roles changed. Review the list before saving.",
            );
        }
        const answered = answerQuestion(
          lead,
          answer,
          value.answerScope === "remember",
          entry,
        );
        return { ...result(), ...answered, undoId: entry.finish("answer") };
      }

      if (value.answerScope === "employer") {
        const live = openLinks(chosen.map((task) => task.id)).filter(
          waitsOnItem,
        );
        const roles = waitingApplications(live);
        const selected = new Set(
          value.applicationIds ?? (roles.length === 1 ? [roles[0]!.id] : []),
        );
        const targets = roles.filter((role) => selected.has(role.id));
        if (
          !selected.size ||
          targets.length !== selected.size ||
          new Set(targets.map((role) => role.company)).size !== 1 ||
          (targets.length > 1 && !targets[0]?.company.trim())
        )
          throw new Error("Choose a waiting role or the roles at one company.");
        const pending = new Set<number>();
        const recipients: Link[] = [];
        let keptForEmployer = false;
        const linkedMembers = new Set(linkedOnly(lead, chosen));
        for (const id of selected) entry.capture("applications", { id });
        for (const task of chosen) {
          const links = live.filter(
            (link) =>
              link.task_id === task.id && selected.has(link.application_id),
          );
          if (!links.length) continue;
          entry.capture("needs_you", { id: task.id });
          // Even a value accepted by both controls may mean different things
          // (years of experience versus a numeric rating).
          const fitted = linkedMembers.has(task)
            ? undefined
            : fitAnswers([task], answer).get(task.id);
          if (fitted === undefined) {
            // Keep the person's original words as a fact. Leave this
            // different-format control open for the model to interpret.
            const copy = answeredCopy(entry, lead, answer);
            for (const link of links) {
              const field = `${link.field_key}:answered:${copy}`;
              entry.capture("application_needs_you", {
                application_id: link.application_id,
                field_key: field,
              });
              sql(`INSERT INTO application_needs_you(application_id, attempt, field_key, task_id)
                SELECT id, attempt, ?, ? FROM applications WHERE id = ?`).run(
                field,
                copy,
                link.application_id,
              );
              pending.add(link.application_id);
            }
            leftOpen.push(task.id);
            continue;
          }
          recipients.push(...links);
          const shared = sql(
            "SELECT count(*) AS n FROM application_needs_you WHERE task_id = ?",
          ).get(task.id) as { n: number };
          if (shared.n > links.length) {
            const copy = answeredCopy(entry, task, fitted);
            for (const { application_id, field_key } of links) {
              entry.capture("application_needs_you", {
                application_id,
                field_key,
              });
              sql(
                "UPDATE application_needs_you SET task_id = ? WHERE application_id = ? AND field_key = ?",
              ).run(copy, application_id, field_key);
            }
            queued += deps.resolve(deps.get(copy)!, fitted);
          } else {
            entry.capture("needs_you_drafts", { task_id: task.id });
            sql(
              "UPDATE needs_you SET answer_scope = 'employer' WHERE id = ?",
            ).run(task.id);
            queued += deps.resolve(task, fitted);
            // Both role-only and employer-wide answers use the legacy
            // 'employer' column. Only the latter enter the shared facts
            // snapshot. A per-role copy has no employer key.
            keptForEmployer ||= Boolean(
              sql(`SELECT 1 FROM needs_you t ${EMPLOYER_ANSWER_EDIT_JOIN}
                WHERE t.id = ? AND ${KEPT_EMPLOYER_ANSWER}
                AND ${EFFECTIVE_EMPLOYER_SCOPE} = 'employer'`).get(task.id),
            );
          }
          resolved++;
        }
        // An answer no model labeled stays the person's fact for this
        // employer, kept with where it was given for later forms to judge.
        if (
          resolved &&
          !chosen.some(
            (task) => task.answer_scope || task.fact_key || task.profile_target,
          )
        ) {
          entry.capture("application_facts_revision", { id: 1 });
          saveEmployerFact(entry, lead, answer, targets);
          savedToProfile = true;
        } else if (keptForEmployer) {
          // A labeled answer kept to this employer is a fact for its other
          // waiting roles too (Apply offers it there), including one that
          // parks later on facts read before it. Their model reviews it.
          entry.capture("application_facts_revision", { id: 1 });
          advanceApplicationFacts(store);
        }
        // A scoped answer can resolve a copy, leaving the original open
        // for a different role. Its editor must not inherit the used draft.
        if (
          (resolved || pending.size) &&
          value.draftRevision &&
          deps.get(lead.id)?.resolved_at === null
        ) {
          entry.capture("needs_you_drafts", { task_id: lead.id });
          sql(
            "DELETE FROM needs_you_drafts WHERE task_id=? AND revision=? AND workbench_json IS NOT NULL",
          ).run(lead.id, value.draftRevision);
        }
        rechecking = recheck(entry, pending);
        if (pending.size) deps.changed();
        return {
          ...result(),
          recipients: waitingApplications(recipients),
          undoId: batch ? null : entry.finish("scoped_answer"),
        };
      }

      const all = [...chosen, ...sameAnswerGroupSiblings(chosen)];
      captureTasks(
        entry,
        all.map((task) => task.id),
      );
      // A question on this card only through the asking models' links stays
      // with its own form's model, which reads this answer on recheck.
      const linkedMembers = linkedOnly(lead, all);
      leftOpen.push(...linkedMembers.map((task) => task.id));
      const fitted = fitAnswers(
        all.filter((task) => !linkedMembers.includes(task)),
        answer,
        leftOpen,
      );
      // Resolve changes the application state and closes its question. Read
      // the current links here, including matches added since the preview.
      const recipients = waitingApplications(
        openLinks([...fitted.keys()]).filter(waitsOnItem),
      );
      // Save ONCE under the actual question the person answered (`lead`) so
      // provenance stays attached to its own prompt, options, and terms. Never
      // fabricate separate `form_answers` rows under other tasks' prompts/keys.
      // A job condition or an unresolved jurisdiction cannot be represented by
      // country alone; those answers stay dated on the application links below.
      // The person's answer is a new fact for every waiting form when it writes
      // a reusable answer or Profile fact. Capture before either write so Undo
      // records only actual shared-fact advances, never local-only replies.
      entry.capture("application_facts_revision", { id: 1 });
      let answerId: number | undefined;
      const leadKeys: Array<{ answer_key: string; country: string }> = [];
      if (fitted.has(lead.id) && lead.input !== "file") {
        const parsedLead = deps.toTask(lead);
        const leadCountry = reusableAnswerCountry(parsedLead);
        if (leadCountry !== null) {
          const leadCompanies =
            taskLinkedCompanies(store, [lead.id]).get(lead.id) ?? [];
          const safePrompt = sanitizePromptForCompanies(
            parsedLead.prompt,
            leadCompanies,
            [],
          );
          answerId = writeReusableAnswer(
            entry,
            lead.answer_key,
            leadCountry,
            safePrompt === parsedLead.prompt
              ? parsedLead
              : { ...parsedLead, prompt: safePrompt },
            fitted.get(lead.id)!,
          );
          leadKeys.push({ answer_key: lead.answer_key, country: leadCountry });
        }
      }
      // null: saved answers only. Unset: the field the model named (when its
      // value type fits this card's input and answer), else a standing fact.
      // Duplicating a dated permit answer into standing facts would leave
      // an undated copy behind when the person edits or forgets the answer.
      const leadEligibility = deps.toTask(lead).askReason?.eligibilityContext;
      if (
        value.profileTarget !== null &&
        (!leadEligibility || value.profileTarget !== undefined)
      ) {
        const leadInput = deps.inputOf(lead) as NeedsYouTask["input"];
        const fallbackTarget = all
          .map(
            (task) =>
              ProfileAnswerTargetSchema.safeParse(task.profile_target).data,
          )
          .find((candidate): candidate is ProfileAnswerTarget => {
            if (
              candidate === undefined ||
              !profileTargetFitsInput(candidate, leadInput)
            )
              return false;
            if (
              leadEligibility &&
              candidate === "workEligibility.requiresVisaSponsorship"
            )
              return false;
            if (PROFILE_ANSWER_TARGETS[candidate].value === "number") {
              const numeric = Number(answer);
              if (!Number.isInteger(numeric) || numeric < 0) return false;
            }
            return true;
          });
        const target = value.profileTarget ?? fallbackTarget;
        saveToProfile(entry, lead, answer, target);
        savedToProfile = true;
      }
      const resolvedTaskIds: number[] = [];
      for (const task of all) {
        const text = fitted.get(task.id);
        if (text === undefined || deps.get(task.id)?.resolved_at !== null)
          continue;
        queued += deps.resolve(task, text, "reply", answerId);
        resolved++;
        resolvedTaskIds.push(task.id);
      }
      // Forms directly linked to this fact read it now. Every other waiting
      // form, including a member of this card whose own choices lack the
      // answer or a differently scoped chain, is reviewed by the model once
      // the edits settle.
      rechecking = recheckLinked(entry, leadKeys, [
        ...resolvedTaskIds,
        ...linkedMembers.map((task) => task.id),
      ]);
      deps.changed();
      return { ...result(), recipients, undoId: entry.finish("answer") };

      function result() {
        return { resolved, queued, rechecking, leftOpen, savedToProfile };
      }
    });
  }

  function skip(
    input: NeedsYouTriageCommandInput<"skip_needs_you">,
  ): NeedsYouTriageCommandOutput<"skip_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.skip_needs_you.input.parse(input);
    return store.transaction(() => {
      const ids = JSON.stringify(taskIds);
      // Only what the card holds now (as openLinks): an open item and the
      // attempt it was asked in. A resolved item, or a link from an earlier
      // attempt, never stops a newer attempt of the same application.
      const applications = sql(`SELECT DISTINCT a.id, a.state, a.posting_closed,
          CASE
            WHEN a.submission_outcome_json IS NULL THEN 0
            WHEN NOT json_valid(a.submission_outcome_json) THEN 1
            ELSE COALESCE(json_extract(a.submission_outcome_json, '$.outcome'), 'outcome_uncertain') <> 'not_submitted'
          END AS sent, j.company
        FROM application_needs_you n
        JOIN needs_you t ON t.id = n.task_id AND t.resolved_at IS NULL
        JOIN applications a ON a.id = n.application_id AND n.attempt = a.attempt
        JOIN jobs j ON j.id = a.job_id
        WHERE n.task_id IN (SELECT value FROM json_each(?)) AND a.submitted_at IS NULL AND ${APPLICATION_NOT_ARCHIVED}
          AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed')`).all(
        ids,
      ) as Array<{
        id: number;
        state: string;
        posting_closed: number;
        sent: number;
        company: string;
      }>;
      // A run at work (including a browser step currently Checking… in the
      // background, whose application is in `running`) keeps going; a form
      // that may already have been sent waits for its proof; a closed posting
      // is archived, not skipped.
      const skippable = applications.filter(
        (a) =>
          !["running", "submitting"].includes(a.state) &&
          !a.sent &&
          !a.posting_closed,
      );
      const appIds = JSON.stringify(skippable.map((a) => a.id));
      const affected = (
        sql(`SELECT DISTINCT task_id AS id FROM application_needs_you
          WHERE application_id IN (SELECT value FROM json_each(?))
          UNION SELECT value FROM json_each(?)`).all(appIds, ids) as {
          id: number;
        }[]
      ).map((row) => row.id);
      const openBefore = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      const entry = journal.begin();
      captureTasks(entry, affected);
      entry.captureWhere(
        "application_needs_you",
        "application_id IN (SELECT value FROM json_each(?))",
        [appIds],
      );
      const now = Date.now();
      for (const application of skippable) {
        sql(`UPDATE applications SET state = 'stopped', disposition = 'skipped', error = ?,
          updated_at = ?, answer_recheck_at = NULL WHERE id = ?`).run(
          SKIPPED_IN_NEEDS_YOU,
          now,
          application.id,
        );
        sql("DELETE FROM application_needs_you WHERE application_id = ?").run(
          application.id,
        );
      }
      // An item nothing else waits on closes (the link triggers close most);
      // a job site's sign-in stays.
      sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = needs_you.id AND n.attempt = a.attempt
            AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed'))
        AND NOT EXISTS (SELECT 1 FROM source_needs_you s WHERE s.task_id = needs_you.id)`).run(
        now,
        JSON.stringify(affected),
      );
      sql(`DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM needs_you t WHERE t.id = task_id AND t.resolved_at IS NOT NULL)`).run(
        JSON.stringify(affected),
      );
      const openAfter = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      for (const company of new Set(skippable.map((a) => a.company)))
        invalidateEmployerFits(store, company);
      deps.changed();
      return {
        skipped: skippable.length,
        closedItems: openBefore - openAfter,
        kept: applications.length - skippable.length,
        undoId: entry.finish("skip"),
      };
    });
  }

  function park(
    input: NeedsYouTriageCommandInput<"park_needs_you">,
  ): NeedsYouTriageCommandOutput<"park_needs_you"> {
    const { taskIds, parked } =
      NEEDS_YOU_TRIAGE_COMMANDS.park_needs_you.input.parse(input);
    return store.transaction(() => {
      const entry = journal.begin();
      entry.captureWhere(
        "needs_you",
        "id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(taskIds)],
      );
      const result = sql(
        `UPDATE needs_you SET parked_at = ? WHERE id IN (SELECT value FROM json_each(?))
         AND resolved_at IS NULL AND parked_at IS ${parked ? "" : "NOT "}NULL`,
      ).run(parked ? Date.now() : null, JSON.stringify(taskIds));
      if (result.changes) deps.changed();
      return {
        changed: Number(result.changes),
        undoId: entry.finish(parked ? "park" : "unpark"),
      };
    });
  }

  /**
   * Keeps "don't ask me this again" as the person's standing instruction in
   * Profile, one line per question, so every later form's model reads it.
   * How a later form handles the field stays that model's decision.
   */
  function saveDeclined(entry: Journal, tasks: readonly Task[]) {
    entry.capture("profile", { id: 1 });
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const lines = new Map<string, string>();
    const companiesByTask = taskLinkedCompanies(
      store,
      tasks.map((task) => task.id),
    );
    for (const task of tasks) {
      const safePrompt = sanitizePromptForCompanies(
        task.prompt,
        companiesByTask.get(task.id) ?? [],
        [],
      );
      const question = cleanFormQuestionPrompt(safePrompt) || safePrompt;
      const head = `${DECLINED_FACT_PREFIX} "${question}"`;
      lines.set(head, `${head}. ${DECLINED_FACT_RULE}`);
    }
    const profile = createProfileStore(store);
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    const heads = [...lines.keys()];
    // One line per question: declining again replaces the older line.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter(
            (line) => !heads.some((head) => line.startsWith(head)),
          ),
          ...lines.values(),
        ],
      },
    });
  }

  /**
   * The person chose not to answer: the question closes for every waiting
   * form (and the questions the model linked to the same fact), the choice
   * is kept in Profile for later forms, and forms with nothing else open
   * continue. Nothing is sent by this; one Undo restores all of it.
   */
  function decline(
    input: NeedsYouTriageCommandInput<"decline_needs_you">,
  ): NeedsYouTriageCommandOutput<"decline_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.decline_needs_you.input.parse(input);
    return store.transaction(() => {
      const chosen = [...new Set(taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task &&
            task.kind === "question" &&
            task.resolved_at === null &&
            task.input !== "file" &&
            !perApplicationTask(task),
        );
      if (!chosen.length)
        throw new Error("These questions were already answered or closed.");
      const all = [...chosen, ...sameAnswerGroupSiblings(chosen)];
      // The facts waiting forms hold before this choice, for their review.
      ensureFactsSnapshot(store);
      const entry = journal.begin();
      captureTasks(
        entry,
        all.map((task) => task.id),
      );
      entry.capture("application_facts_revision", { id: 1 });
      saveDeclined(entry, all);
      let declined = 0;
      let queued = 0;
      for (const task of all) {
        if (deps.get(task.id)?.resolved_at !== null) continue;
        queued += deps.resolve(task, null);
        declined++;
      }
      // Other waiting forms read the new instruction once the edits settle.
      advanceApplicationFacts(store);
      deps.changed();
      return { declined, queued, undoId: entry.finish("decline") };
    });
  }

  /**
   * Checks waiting items again with what the person has saved since they
   * opened: a saved answer for the same question settles it now, and every
   * other waiting form reads its facts again, so its model decides whether
   * Profile and saved answers already cover what it asked.
   */
  function recheckItems(
    input: NeedsYouTriageCommandInput<"recheck_needs_you">,
  ): NeedsYouTriageCommandOutput<"recheck_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.recheck_needs_you.input.parse(input);
    return store.transaction(() => {
      const drafted = new Set(
        sql(DRAFTED_QUESTION_IDS)
          .all()
          .map((row) => Number(row.id)),
      );
      const questions = [...new Set(taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task &&
            task.kind === "question" &&
            task.resolved_at === null &&
            !task.parked_at &&
            !drafted.has(task.id) &&
            task.input !== "file" &&
            !perApplicationTask(task),
        );
      const entry = journal.begin();
      let resolved = 0;
      let queued = 0;
      for (const task of questions) {
        if (task.answer_scope === "employer") continue;
        // Application-model handoffs carry an ask reason and opt out of legacy
        // key-only reuse; their next recheck run reads saved answers with full
        // prompt/terms context instead of auto-resolving by key alone.
        if (task.reuse_prompt !== 1 && task.ask_reason_json !== null) continue;
        const country = reusableAnswerCountry(deps.toTask(task));
        if (country === null) continue;
        const saved = sql(`SELECT id, answer, input FROM form_answers
            WHERE answer_key = ? AND country = ? AND site_origin IN ('', ?)
              AND needs_confirmation = 0
            ORDER BY (site_origin = ?) DESC, updated_at DESC, id DESC LIMIT 1`).get(
          task.answer_key,
          country,
          task.site_origin,
          task.site_origin,
        ) as { id: number; answer: string; input: string } | undefined;
        if (!saved || saved.input !== deps.inputOf(task)) continue;
        let fitted: string;
        try {
          fitted = deps.validateAnswer(task, saved.answer);
        } catch {
          // Another form's choices: its model reads the answer below.
          continue;
        }
        captureTasks(entry, [task.id]);
        queued += deps.resolve(task, fitted, "reuse", saved.id);
        resolved++;
      }
      const waiting = new Set(
        openLinks(questions.map((task) => task.id))
          .filter((link) => link.kind === "question" && waitsOnItem(link))
          .map((link) => link.application_id),
      );
      const requested = recheck(entry, waiting);
      // The timestamp records intent. Only the same queue that Apply can
      // claim counts as ready (another step or a draft can keep a form open).
      const due = requested
        ? applicationsDueForRecheck(store)
        : new Set<number>();
      const rechecking = [...waiting].filter((id) => due.has(id)).length;
      if (resolved || requested) deps.changed();
      return {
        resolved,
        queued,
        rechecking,
        waiting: requested - rechecking,
        undoId: entry.finish("recheck"),
      };
    });
  }

  function archiveClosed(
    input: NeedsYouTriageCommandInput<"archive_closed_needs_you">,
  ): NeedsYouTriageCommandOutput<"archive_closed_needs_you"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.archive_closed_needs_you.input.parse(input);
    return store.transaction(() => {
      const { answerOnce, onPage, writeUpload, parked } = triage();
      const closed = new Set<number>();
      for (const group of answerOnce)
        if (group.closed) for (const id of group.taskIds) closed.add(id);
      for (const entry of [
        ...onPage.flatMap((group) => group.items),
        ...writeUpload,
        ...parked,
      ])
        if (entry.closed) closed.add(entry.task.id);
      const chosen = value.taskIds
        ? value.taskIds.filter((id) => closed.has(id))
        : [...closed];
      if (!chosen.length) return { archived: 0, undoId: null };
      const entry = journal.begin();
      captureTasks(entry, chosen);
      // Closed postings do not continue: the items close without queueing.
      const result =
        sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL`).run(Date.now(), JSON.stringify(chosen));
      sql(
        "DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify(chosen));
      deps.changed();
      return {
        archived: Number(result.changes),
        undoId: entry.finish("archive"),
      };
    });
  }

  function promoteAnswers(
    input: NeedsYouTriageCommandInput<"promote_form_answers">,
  ): NeedsYouTriageCommandOutput<"promote_form_answers"> {
    const { ids } =
      NEEDS_YOU_TRIAGE_COMMANDS.promote_form_answers.input.parse(input);
    return store.transaction(() => {
      const rows = sql(
        "SELECT id, answer_key, country, site_origin FROM form_answers WHERE id IN (SELECT value FROM json_each(?)) AND site_origin <> '' ORDER BY updated_at, id",
      ).all(JSON.stringify(ids)) as Array<{
        id: number;
        answer_key: string;
        country: string;
        site_origin: string;
      }>;
      if (!rows.length)
        return { promoted: 0, queued: 0, rechecking: 0, undoId: null };
      const entry = journal.begin();
      for (const row of rows)
        captureAnswers(entry, row.answer_key, row.country);
      const waiting = sql(`SELECT t.* FROM needs_you t JOIN json_each(?) k
          ON json_extract(k.value, '$[0]') = t.answer_key AND json_extract(k.value, '$[1]') = t.country
        WHERE t.kind = 'question' AND t.resolved_at IS NULL
          AND COALESCE(t.answer_scope, '') <> 'employer'
          AND (t.reuse_prompt = 1 OR t.ask_reason_json IS NULL)
          -- A hiring country's question waits for its form's own check.
          AND NOT (json_valid(t.ask_reason_json)
            AND json_extract(t.ask_reason_json, '$.eligibilityContext') IS NOT NULL)
          AND ${SHARED_ANSWER_TARGET}`).all(
        JSON.stringify(rows.map((row) => [row.answer_key, row.country])),
      ) as Task[];
      captureTasks(
        entry,
        waiting.map((task) => task.id),
      );
      const replacements = new Map<number, number>();
      const now = Date.now();
      for (const row of rows) {
        const global = sql(
          "SELECT id FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ''",
        ).get(row.answer_key, row.country) as { id: number } | undefined;
        if (global) {
          // The newest site answer becomes the one for every site.
          sql(`UPDATE form_answers SET (prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, fact_key, updated_at) =
            (SELECT prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, fact_key, ?
             FROM form_answers WHERE id = ?) WHERE id = ?`).run(
            now,
            row.id,
            global.id,
          );
          replacements.set(row.id, global.id);
          sql("DELETE FROM form_answers WHERE id = ?").run(row.id);
        } else
          sql(
            "UPDATE form_answers SET site_origin = '', updated_at = ? WHERE id = ?",
          ).run(now, row.id);
      }
      remapAnswerSources(entry, replacements);
      let queued = 0;
      for (const task of waiting) {
        const saved = sql(
          "SELECT id, answer, input FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = '' AND needs_confirmation = 0",
        ).get(task.answer_key, task.country) as
          | { id: number; answer: string; input: string }
          | undefined;
        if (!saved || saved.input !== deps.inputOf(task)) continue;
        try {
          queued += deps.resolve(
            task,
            deps.validateAnswer(task, saved.answer),
            "reuse",
            saved.id,
          );
        } catch {
          /* Another site's options: the form's next check decides. */
        }
      }
      const confirmed = rows.filter((row) =>
        sql(
          "SELECT 1 FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = '' AND needs_confirmation = 0",
        ).get(row.answer_key, row.country),
      );
      const rechecking = recheckLinked(entry, confirmed);
      deps.savedAnswersChanged();
      deps.changed();
      return {
        promoted: rows.length,
        queued,
        rechecking,
        undoId: entry.finish("promote"),
      };
    });
  }

  function employerAnswerRoles(taskIds: readonly number[]) {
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
  function recordedUses(sourceIds: readonly string[]) {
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
    const uses = recordedUses([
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

  /**
   * The person's correction for later forms. The question keeps the answer
   * that was used, so every sent application keeps its record.
   */
  function changeEmployerAnswer(
    input: NeedsYouTriageCommandInput<"change_employer_answer">,
  ): NeedsYouTriageCommandOutput<"change_employer_answer"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.change_employer_answer.input.parse(input);
    return store.transaction(() => {
      const task = sql(
        `SELECT t.* FROM needs_you t WHERE t.id = ? AND ${KEPT_EMPLOYER_ANSWER}`,
      ).get(value.taskId) as (Task & { answer: string }) | undefined;
      if (!task)
        throw new Error("This answer is no longer kept for an employer.");
      const current = sql(
        "SELECT answer, scope FROM employer_answer_edits WHERE task_id = ?",
      ).get(task.id) as
        | { answer: string | null; scope: EmployerAnswerUse | null }
        | undefined;
      let answer = current?.answer ?? null;
      let scope = current?.scope ?? null;
      if (value.answer !== undefined) {
        const fitted = deps.validateAnswer(task, value.answer);
        answer = fitted === task.answer ? null : fitted;
      }
      const original = task.question_employer_key ? "employer" : "role";
      if (value.use !== undefined) {
        if (value.use === "employer" && original === "role") {
          // Reuse at an employer needs that employer's name on its roles.
          const companies = new Set(
            employerAnswerRoles([task.id]).map((role) =>
              strictEmployerKey(role.company),
            ),
          );
          if (companies.size !== 1 || companies.has(null))
            throw new Error(
              "This answer's roles don't name one employer, so it stays with them.",
            );
        }
        scope = value.use === original ? null : value.use;
      }
      if (
        answer === (current?.answer ?? null) &&
        scope === (current?.scope ?? null)
      )
        return { changed: false, undoId: null };
      const beforeUse = current?.scope ?? original;
      const afterUse = scope ?? original;
      const affectsEmployerFacts =
        beforeUse === "employer" || afterUse === "employer";
      if (affectsEmployerFacts) ensureFactsSnapshot(store);
      const entry = journal.begin();
      entry.capture("employer_answer_edits", { task_id: task.id }, !current);
      const at = Date.now();
      if (answer === null && scope === null)
        sql("DELETE FROM employer_answer_edits WHERE task_id = ?").run(task.id);
      else
        sql(`INSERT INTO employer_answer_edits (task_id, answer, scope, updated_at)
          VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET
          answer = excluded.answer, scope = excluded.scope, updated_at = excluded.updated_at`).run(
          task.id,
          answer,
          scope,
          at,
        );
      // The change in order, so the list can show what later forms had
      // when. Undo takes it back with the edit.
      const logged = Number(
        sql(`INSERT INTO employer_answer_history (task_id, at, answer, use)
          VALUES (?, ?, ?, ?)`).run(
          task.id,
          at,
          answer ?? task.answer,
          afterUse,
        ).lastInsertRowid,
      );
      entry.capture("employer_answer_history", { id: logged }, true);
      if (affectsEmployerFacts) {
        // What later forms at this employer are told changed: the waiting
        // ones read it once the edit settles, if their model says it helps.
        entry.capture("application_facts_revision", { id: 1 });
        advanceApplicationFacts(store);
      }
      deps.changed();
      return { changed: true, undoId: entry.finish("employer_answer") };
    });
  }

  function undo(
    input: NeedsYouTriageCommandInput<"undo_needs_you_bulk">,
  ): NeedsYouTriageCommandOutput<"undo_needs_you_bulk"> {
    const { undoId } =
      NEEDS_YOU_TRIAGE_COMMANDS.undo_needs_you_bulk.input.parse(input);
    return store.transaction(() => {
      const { changed, skipped, tables, alreadyResumed } = journal.undo(undoId);
      // savedAnswersChanged records the restored revision itself.
      if (tables.has("form_answers")) deps.savedAnswersChanged();
      else if (tables.has("application_facts_revision"))
        advanceApplicationFacts(store);
      if (tables.has("profile_settings"))
        store.notify({
          cause: "settings",
          stages: [],
          ids: [],
          searchId: null,
        });
      if (tables.has("profile") || tables.has("profile_items"))
        store.notify(
          { cause: "profile", stages: [], ids: [], searchId: null },
          // The journal already recorded this change of facts.
          tables.has("application_facts_revision")
            ? { profileSetupOnly: true }
            : undefined,
        );
      if (changed) deps.changed();
      return {
        changed,
        skipped,
        ...(alreadyResumed ? { alreadyResumed } : {}),
      };
    });
  }

  /** Undo of one employer answer change, and of nothing else. */
  function undoEmployerAnswerChange(undoId: number) {
    const entry = sql(
      "SELECT action FROM needs_you_bulk_undo WHERE id = ?",
    ).get(undoId) as { action: string } | undefined;
    if (entry && entry.action !== "employer_answer")
      throw new Error("That Undo is not for an answer kept to one employer.");
    if (!entry) return { changed: 0, skipped: 0 };
    const { changed, skipped } = undo({ undoId });
    return { changed, skipped };
  }

  return {
    triage,
    withEligibilityChoice,
    answerProgress,
    dismissAnswerProgress,
    waitingQuestions,
    answerReviewedQuestions,
    answerQuestion,
    previewAnswerReuse,
    recheckLinked,
    answerGroup,
    skip,
    park,
    decline,
    recheckItems,
    archiveClosed,
    promoteAnswers,
    employerAnswers,
    changeEmployerAnswer,
    undoEmployerAnswerChange,
    undo,
  };
}
