import {
  ACTIONABLE_READY_APPLICATION,
  IN_SEND_REVIEW,
  reviewQueue,
} from "./application-send-review";
import { readSiteProfileSteps } from "./job-sites";
import {
  sameSavedChoice,
  SavedOptionFallbackSchema,
  type SavedOptionFallback,
  SavedFormAnswerKeySchema,
  SavedFormAnswerChangeSchema,
  NeedsYouSelectionQuerySchema,
  type NeedsYouSelectionQuery,
  type SavedFormAnswerKey,
  type CandidateAnswerKind,
  normalizeFormQuestionPrompt,
  isEligibilityConflictConfirmKey,
  reusableAnswerCountry,
  savedQuestionMatches,
  formQuestionText,
  preserveTechnologyTokens,
  cleanFormQuestionPrompt,
  RememberFormAnswerInputSchema,
  type RememberFormAnswerInput,
  type FormAnswerLookup,
  type FormAnswerMatch,
  AnswerNeedsYouInputSchema,
  FormAnswerScopeSchema,
  parseMultiChoiceAnswer,
  NeedsYouTaskSchema,
  NeedsYouCountsSchema,
  SaveNeedsYouDraftInputSchema,
  SavedFormAnswersQuerySchema,
  SaveFormAnswerInputSchema,
  ForgetFormAnswersInputSchema,
  type NeedsYouCounts,
  type NeedsYouDetails,
  type SaveNeedsYouDraftInput,
  type SaveNeedsYouDraftResult,
  type SavedFormAnswersQuery,
  type SavedFormAnswersPage,
  type SavedFormAnswer,
  type SaveFormAnswerInput,
  type ForgetFormAnswersInput,
  NeedsYouListQuerySchema,
  RequestNeedsYouInputSchema,
  type AnswerNeedsYouInput,
  type AnswerNeedsYouResult,
  type FormAnswerScope,
  type NeedsYouPage,
  type NeedsYouListQuery,
  type NeedsYouTask,
  type RequestNeedsYouInput,
  type RequestNeedsYouResult,
} from "@nestor/contracts";

import { sanitizeReopenUrl } from "@nestor/core/run-trace";
import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import {
  employerIdentitiesCompatible,
  normalizeEmployerKey,
  readOpenEmployerNeedsYouRows,
  samePostingForEmployers,
  strictEmployerKey,
  summarizeEmployerNeedsYouRows,
} from "./employer-needs-you";
import {
  extractObservedApplicationTargetUrls,
  indexedApplyTargetUrlsForJob,
  recordObservedUrlsForJob,
} from "./observed-apply-urls";
import {
  ensureFactsSnapshot,
  NOT_ELIGIBILITY_CONFLICT_CONFIRM,
} from "./answer-recheck";
import {
  EFFECTIVE_ANSWER,
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  KEPT_EMPLOYER_ANSWER,
  employerAnswerSourceId,
} from "./employer-answer-edits";
import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import { createRowUndo } from "./row-undo";
import { createPriorRoleDecisions } from "./prior-role-decisions";
import { createWaitAgain } from "./needs-you-wait-again";
import {
  createNeedsYouBulk,
  readNeedsYouDraft,
  readNeedsYouWorkload,
  SHARED_ANSWER_TARGET,
  UNARCHIVED_APPLICATION,
  VISIBLE_NEEDS_YOU_TASK,
} from "./needs-you-bulk";

export type Task = {
  ask_reason_json?: string | null;
  id: number;
  kind: NeedsYouTask["kind"];
  answer_key: string;
  country: string;
  site_origin: string;
  prompt: string;
  prompt_key: string;
  reuse_prompt: number;
  input: NeedsYouTask["input"];
  /** 1: a "choice" row that takes several options (`multi_choice`). */
  multiple?: number;
  options_json: string;
  opened_at: number;
  resolved_at: number | null;
  answer: string | null;
  source_id?: number | null;
  source_label?: string | null;
  source_url?: string | null;
  waiting_company?: string | null;
  waiting_title?: string | null;
  waiting_count?: number | null;
  blocked_url?: string | null;
  page_url?: string | null;
  answer_scope?: string | null;
  question_employer_key?: string | null;
  profile_target?: string | null;
  fact_key?: string | null;
  same_as_task_id?: number | null;
  parked_at?: number | null;
};

type SavedLookup = {
  option_fallback_json: string | null;
  id: number;
  prompt: string;
  answer: string;
  answer_key: string;
  country: string;
  site_origin: string;
  kind: CandidateAnswerKind;
  input: string;
  options_json: string;
  role_families_json: string;
  proof_entry_ids_json: string;
};

const SELECT_PLACEHOLDER_SUFFIX = /\s+(?:[—–-])\s+select(?:\.{3}|…)?\s*$/iu;

/** Strips trailing combobox placeholder suffixes like " — Select..." from question prompts. */
function stripSelectPlaceholderSuffix(prompt: string): string {
  const stripped = prompt.replace(SELECT_PLACEHOLDER_SUFFIX, "").trim();
  return stripped || prompt;
}

/** Conflicting answers to one meaning are a person decision, never a latest-row guess. */
function uniquePromptAnswer<T extends { prompt: string; answer: string }>(
  rows: readonly T[],
  prompt: string,
): T | null {
  const matching = rows.filter((row) =>
    savedQuestionMatches(row.prompt, prompt, row.answer),
  );
  if (new Set(matching.map((row) => row.answer.trim())).size !== 1) return null;
  return (
    matching.find(
      (row) =>
        normalizeFormQuestionPrompt(row.prompt) ===
        normalizeFormQuestionPrompt(prompt),
    ) ??
    matching[0] ??
    null
  );
}

/**
 * A row's answer format. `needs_you` keeps multi_choice as `choice` with
 * `multiple = 1`; `form_answers` stores it as written.
 */
export function inputOf(row: { input: string; multiple?: number }): string {
  return row.multiple === 1 ? "multi_choice" : row.input;
}

/** What a list shows of an answer: a multi_choice selection as its options. */
function answerPreview(input: string, answer: string): string {
  if (input === "multi_choice")
    try {
      const chosen = JSON.parse(answer) as unknown;
      if (Array.isArray(chosen)) return chosen.join(", ").slice(0, 140);
    } catch {
      /* Shown as stored. */
    }
  return answer.slice(0, 140);
}

function formatDigest(
  value: Pick<RequestNeedsYouInput, "input" | "options">,
): string {
  return createHash("sha256")
    .update(JSON.stringify([value.input, [...new Set(value.options)].sort()]))
    .digest("hex")
    .slice(0, 12);
}

function sameFormat(
  row: { input: string; multiple?: number; options_json: string },
  question: Pick<RequestNeedsYouInput, "input" | "options">,
): boolean {
  const options = JSON.parse(row.options_json) as string[];
  return (
    inputOf(row) === question.input &&
    JSON.stringify([...new Set(options)].sort()) ===
      JSON.stringify([...new Set(question.options)].sort())
  );
}

function compatibleYesNoFormat(
  task: Task,
  value: Pick<RequestNeedsYouInput, "input" | "options">,
): boolean {
  if (
    !["text", "boolean"].includes(task.input) ||
    !["text", "boolean"].includes(value.input) ||
    (task.input !== "boolean" && value.input !== "boolean")
  )
    return false;
  const options = JSON.parse(task.options_json) as string[];
  const fits = (input: string, choices: readonly string[]) =>
    input === "text"
      ? choices.length === 0
      : choices.length === 0 ||
        (choices.length === 2 &&
          choices.some((choice) => choice.toLowerCase() === "yes") &&
          choices.some((choice) => choice.toLowerCase() === "no"));
  return fits(task.input, options) && fits(value.input, value.options);
}

/**
 * Effective country or job-conditional eligibility scope for a Needs you task
 * or request. Job-conditional and country-less eligibility questions isolate
 * by fingerprint so different roles or regions never merge onto one card.
 */
export function effectiveTaskCountryScope(
  country: string,
  askReason: NeedsYouTask["askReason"],
  fallbackId?: number,
): string {
  const eligibility = askReason?.eligibilityContext;
  if (eligibility?.jobId != null) {
    return `elig:${eligibility.fingerprint || fallbackId || ""}`;
  }
  if (eligibility?.country) return eligibility.country;
  if (country) return country;
  if (eligibility) {
    return `elig:${eligibility.fingerprint || fallbackId || ""}`;
  }
  return "";
}

/** One reusable Yes/No question may be rendered as plain text or native choices. */
function compatibleYesNoQuestion(
  task: Task,
  value: Pick<
    RequestNeedsYouInput,
    "input" | "options" | "prompt" | "reusePrompt"
  >,
): boolean {
  const key = (prompt: string) =>
    normalizeFormQuestionPrompt(
      preserveTechnologyTokens(formQuestionText(prompt, true)),
    );
  return (
    value.reusePrompt === true &&
    task.reuse_prompt === 1 &&
    compatibleYesNoFormat(task, value) &&
    key(task.prompt) === key(value.prompt)
  );
}

export function toTask(row: Task): NeedsYouTask {
  const options: unknown = JSON.parse(row.options_json);
  return NeedsYouTaskSchema.parse({
    ...(row.ask_reason_json
      ? { askReason: JSON.parse(row.ask_reason_json) as unknown }
      : {}),
    id: row.id,
    kind: row.kind,
    key: row.answer_key,
    scope: { country: row.country, siteOrigin: row.site_origin },
    prompt: row.prompt,
    input: inputOf(row),
    options,
    openedAt: toIso(row.opened_at),
    ...(row.blocked_url ? { blockedUrl: row.blocked_url } : {}),
    ...(row.page_url ? { pageUrl: row.page_url } : {}),
    ...(row.source_id != null
      ? {
          source: {
            id: row.source_id,
            label: row.source_label,
            url: row.source_url,
          },
        }
      : {}),
    ...(row.answer_scope ? { answerScope: row.answer_scope } : {}),
    ...(row.profile_target ? { profileTarget: row.profile_target } : {}),
    ...(row.fact_key ? { factKey: row.fact_key } : {}),
    ...(row.same_as_task_id ? { sameAsTaskId: row.same_as_task_id } : {}),
    ...(row.parked_at ? { parkedAt: toIso(row.parked_at) } : {}),
    ...(row.waiting_count && row.waiting_title != null
      ? {
          waitingFor: {
            company: row.waiting_company ?? "",
            title: row.waiting_title,
            count: row.waiting_count,
          },
        }
      : {}),
  });
}

const totalCap = 1000;
const matchText = (text: string) =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((word) => `"${word}"*`)
    .join(" AND ");
/** Only current, non-archived siblings can hold up another application. */
export function activeEmployerTasks(store: Pick<JobStore, "sql">, includeParked = false) {
  return readOpenEmployerNeedsYouRows(store, { includeParked });
}

function selectionFilter(
  store: Pick<JobStore, "sql">,
  tab: "tasks" | "saved",
  text: string,
  kind: NeedsYouTask["kind"] | null,
  employer = "",
) {
  const filters = tab === "tasks" ? ["resolved_at IS NULL", VISIBLE_NEEDS_YOU_TASK] : ["1"];
  const params: SQLInputValue[] = [];
  if (tab === "tasks" && kind !== null) {
    filters.push("kind = ?");
    params.push(kind);
  }
  if (tab === "tasks" && employer.trim()) {
    const key = normalizeEmployerKey(employer.trim());
    const employerTaskIds = activeEmployerTasks(store, true)
      .filter((row) => (key && row.employerKey === key) || row.company.toLowerCase() === employer.trim().toLowerCase())
      .map((row) => row.taskId);
    filters.push("id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(employerTaskIds));
  }
  if (text) {
    const match = matchText(text);
    const index = tab === "tasks" ? "needs_you_text" : "form_answers_text";
    if (tab === "tasks") {
      const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const companyTaskIds = tokens.length ? activeEmployerTasks(store, true)
        .filter((row) => {
          const haystack = `${row.company} ${row.employerKey} ${row.prompt}`.toLowerCase();
          return tokens.every((token) => haystack.includes(token));
        }).map((row) => row.taskId) : [];
      if (match && companyTaskIds.length > 0) {
        filters.push(
          `(id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?) OR id IN (SELECT value FROM json_each(?)))`,
        );
        params.push(match, JSON.stringify(companyTaskIds));
      } else if (match) {
        filters.push(
          `id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`,
        );
        params.push(match);
      } else if (companyTaskIds.length > 0) {
        filters.push("id IN (SELECT value FROM json_each(?))");
        params.push(JSON.stringify(companyTaskIds));
      } else {
        filters.push("0");
      }
    } else {
      filters.push(
        match
          ? `id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`
          : "0",
      );
      if (match) params.push(match);
    }
  }
  return { where: filters.join(" AND "), params };
}
export function validateAnswer(
  task: { input: string; multiple?: number; options_json: string },
  answer: string,
): string {
  answer = answer.trim();
  const options = JSON.parse(task.options_json) as string[];
  if (inputOf(task) === "multi_choice") {
    const chosen = parseMultiChoiceAnswer(answer, options);
    if (!chosen) throw new Error("Choose a valid answer for this question.");
    return JSON.stringify(chosen);
  }
  if (!answer) throw new Error("Choose a valid answer for this question.");
  if (task.input === "boolean") {
    const exactOption = options.find((option) => option === answer);
    if (exactOption) return exactOption;
    const lower = answer.toLocaleLowerCase();
    const caseOption = options.find(
      (option) => option.toLocaleLowerCase() === lower,
    );
    if (caseOption) return caseOption;
    if (lower === "yes" || lower === "no") {
      return lower === "yes" ? "Yes" : "No";
    }
    throw new Error("Choose a valid answer for this question.");
  }
  if (
    (task.input === "choice" && !options.includes(answer)) ||
    (task.input === "number" && !Number.isFinite(Number(answer)))
  )
    throw new Error("Choose a valid answer for this question.");
  return answer;
}

const applicationAccessKey = (id: number, field: string) =>
  `application-access:${id}:${field}`;

/** Recover posting-specific instructions from the saved run on older site cards. */
function splitLegacyApplicationAccess(store: JobStore): void {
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
          blocked_url=CASE WHEN blocked_url IS NOT NULL THEN ? END WHERE id=?`)
          .run(pageUrl, pageUrl, row.id);
    }
  });
}

export function createNeedsYouStore(store: JobStore, changed: () => void) {
  const { sql } = store;
  splitLegacyApplicationAccess(store);
  const priorDecisions = createPriorRoleDecisions(store);
  /** The application's own earlier answer as the person now wants it reused:
   * corrected, or none when withdrawn. The stored row is left as it was. */
  const asCorrected = (task: Task | undefined): Task | undefined => {
    if (!task || task.answer === null) return task;
    const edit = sql(
      `SELECT answer, scope FROM employer_answer_edits WHERE task_id = ?
       UNION ALL SELECT NULL, 'withdrawn' FROM forgotten_form_answer_sources WHERE task_id = ?`,
    ).get(task.id, task.id) as { answer: string | null; scope: string | null } | undefined;
    if (!edit) return task;
    if (edit.scope === "withdrawn") return undefined;
    return edit.answer === null ? task : { ...task, answer: edit.answer };
  };
  const savedAnswersChanged = () =>
    store.notify({
      cause: "saved_answers",
      stages: [],
      ids: null,
      searchId: null,
    });
  const undo = createRowUndo(store, {
    journal: "form_answer_undo",
    cause: "application",
  });
  let answerChange: ReturnType<typeof undo.begin> | null = null;
  const get = (id: number) =>
    sql(`SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url
      FROM needs_you t LEFT JOIN source_needs_you n ON n.task_id = t.id
      LEFT JOIN job_sites s ON s.id = n.source_id WHERE t.id = ?`).get(id) as
      | Task
      | undefined;
  const findAnswerRecord = (
    key: string,
    inputScope: Partial<FormAnswerScope> = {},
  ) => {
    const scope = FormAnswerScopeSchema.parse(inputScope);
    const row = sql(
      `SELECT answer, input, options_json FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND needs_confirmation=0`,
    ).get(key, scope.country, scope.siteOrigin) as
      | { answer: string; input: string; options_json: string }
      | undefined;
    return row ?? null;
  };
  const link = (
    input: RequestNeedsYouInput,
    taskId: number,
    shared = false,
  ) => {
    // Keep the answered association when a genuinely refused write needs a
    // new task for this field. It remains an application-local answer source.
    sql(`INSERT OR IGNORE INTO application_needs_you(application_id,attempt,field_key,task_id,question_context_json)
      SELECT n.application_id,n.attempt,n.field_key || ':answered:' || n.task_id,n.task_id,n.question_context_json
      FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
      WHERE n.application_id=? AND n.field_key=? AND n.task_id<>? AND t.answer IS NOT NULL`).run(
      input.applicationId,
      input.fieldKey,
      taskId,
    );
    return sql(
      `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id, question_context_json)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(application_id, field_key) DO UPDATE SET
       attempt = excluded.attempt, task_id = excluded.task_id,
       question_context_json = CASE WHEN excluded.task_id = application_needs_you.task_id
         THEN COALESCE(application_needs_you.question_context_json, excluded.question_context_json)
         ELSE excluded.question_context_json END`,
    ).run(
      input.applicationId,
      input.attempt,
      input.fieldKey,
      taskId,
      // The lead remains editable. Keep each additional field's own
      // wording, site and reason, including automatic same-key matches.
      shared || input.existingQuestionId === taskId
        ? JSON.stringify({
            prompt: input.prompt,
            key: input.key,
            siteOrigin: input.scope.siteOrigin,
            country: input.scope.country,
            options: input.options,
            reusePrompt: input.reusePrompt ? 1 : 0,
            askReasonJson: input.askReason
              ? JSON.stringify(input.askReason)
              : null,
          })
        : null,
    );
  };

  const resolveConsolidationPlan = (
    survivor: Task,
    ids: readonly number[],
    degradeOnConflict: boolean,
  ): {
    duplicates: Task[];
    format: Task;
    answer: { input: NeedsYouTask["input"]; options: string[] };
  } => {
    const survivorScope = effectiveTaskCountryScope(
      survivor.country,
      toTask(survivor).askReason,
      survivor.id,
    );
    const uniqueIds = [...new Set(ids)].filter((id) => id !== survivor.id);
    if (!degradeOnConflict) {
      const duplicates = uniqueIds.map((id) => {
        const task = get(id);
        if (task?.kind !== "question" || task.resolved_at !== null)
          throw new Error(`Needs you question ${id} is no longer open.`);
        if (
          effectiveTaskCountryScope(
            task.country,
            toTask(task).askReason,
            task.id,
          ) !== survivorScope
        )
          throw new Error(
            `Needs you question ${id} belongs to a different country or eligibility scope.`,
          );
        return task;
      });
      // A native Yes/No field needs a Yes/No answer even when another site used text.
      const format =
        [survivor, ...duplicates].find((task) => task.input === "boolean") ??
        survivor;
      const answer = {
        input: toTask(format).input,
        options: JSON.parse(format.options_json) as string[],
      };
      for (const task of [survivor, ...duplicates]) {
        if (!sameFormat(task, answer) && !compatibleYesNoFormat(task, answer))
          throw new Error(
            `Needs you question ${task.id} uses an incompatible answer format.`,
          );
      }
      return { duplicates, format, answer };
    }

    const duplicates: Task[] = [];
    let format: Task = survivor;
    let answer = {
      input: toTask(format).input,
      options: JSON.parse(format.options_json) as string[],
    };
    for (const id of uniqueIds) {
      const candidate = get(id);
      if (candidate?.kind !== "question" || candidate.resolved_at !== null)
        continue;
      if (
        effectiveTaskCountryScope(
          candidate.country,
          toTask(candidate).askReason,
          candidate.id,
        ) !== survivorScope
      )
        continue;
      if (
        !sameFormat(candidate, answer) &&
        !compatibleYesNoFormat(candidate, answer)
      )
        continue;
      if (format.input !== "boolean" && candidate.input === "boolean") {
        const nextAnswer = {
          input: toTask(candidate).input,
          options: JSON.parse(candidate.options_json) as string[],
        };
        if (
          [survivor, ...duplicates].every(
            (existing) =>
              sameFormat(existing, nextAnswer) ||
              compatibleYesNoFormat(existing, nextAnswer),
          )
        ) {
          format = candidate;
          answer = nextAnswer;
        } else {
          continue;
        }
      }
      duplicates.push(candidate);
    }
    return { duplicates, format, answer };
  };

  const applyConsolidationPlan = (
    survivor: Task,
    plan: {
      duplicates: Task[];
      format: Task;
      answer: { input: NeedsYouTask["input"]; options: string[] };
    },
  ) => {
    if (plan.duplicates.length === 0) return survivor;
    if (!sameFormat(survivor, plan.answer)) {
      sql("UPDATE needs_you SET input='boolean',options_json=? WHERE id=?").run(
        plan.format.options_json,
        survivor.id,
      );
    }
    for (const task of [survivor, ...plan.duplicates]) {
      sql(`UPDATE application_needs_you
        SET task_id=?, question_context_json=COALESCE(question_context_json, ?)
        WHERE task_id=?`).run(
        survivor.id,
        JSON.stringify({
          prompt: task.prompt,
          key: task.answer_key,
          siteOrigin: task.site_origin,
          country: task.country,
          options: JSON.parse(task.options_json) as string[],
          reusePrompt: task.reuse_prompt,
          askReasonJson: task.ask_reason_json ?? null,
        }),
        task.id,
      );
      if (task.id !== survivor.id)
        sql(
          "UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL",
        ).run(Date.now(), task.id);
    }
    return get(survivor.id)!;
  };

  const resolve = (
    task: Task,
    answer: string | null,
    origin: "reply" | "reuse" = "reply",
    answerId?: number,
  ): number => {
    const now = Date.now();
    sql("UPDATE needs_you SET resolved_at = ?, answer = ? WHERE id = ?").run(
      now,
      answer,
      task.id,
    );
    if (answerId !== undefined)
      // Each field retains its original question and the exact saved row
      // that resolved it, even when the lead and sibling keys differ.
      sql(`UPDATE application_needs_you SET question_context_json =
        json_set(COALESCE(question_context_json, '{}'), '$.resolvedByAnswerId', ?)
        WHERE task_id = ?`).run(answerId, task.id);
    const queued = sql(
      `UPDATE applications SET state = 'queued', queued_at = ?, updated_at = ?, answer_recheck_at = NULL,
         mode = CASE WHEN (SELECT application_automation_mode FROM profile_settings WHERE id=1)
           = 'confirm_before_submit' THEN 'confirm_before_submit' ELSE mode END
       WHERE id IN (
         SELECT n.application_id FROM application_needs_you n
         JOIN applications a ON a.id = n.application_id
         WHERE n.task_id = ? AND n.attempt = a.attempt AND a.state IN ('needs_you','failed')
           -- A closed posting does not continue; Archive closed settles it.
           AND a.posting_closed = 0 AND a.submitted_at IS NULL AND ${UNARCHIVED_APPLICATION}
       ) AND NOT EXISTS (
         SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
         WHERE n.application_id = applications.id AND n.attempt = applications.attempt
           AND t.resolved_at IS NULL
       ) RETURNING id`,
    ).all(now, now, task.id) as { id: number }[];
    if (queued.length && task.kind === "question" && answer !== null) {
      sql(`INSERT INTO application_answer_runs
        (application_id, task_id, origin, answered_attempt, queued_at)
        SELECT id, ?, ?, attempt, queued_at FROM applications
        WHERE id IN (SELECT value FROM json_each(?))`).run(
        task.id,
        origin,
        JSON.stringify(queued.map((row) => row.id)),
      );
    }
    // If an application still waits on other open questions after this one was
    // resolved, and facts or permissions already changed since that form last
    // ran, reconsider ONLY this application against those unseen changes now
    // that the resolved question no longer blocks it.
    if (task.kind === "question") {
      sql(`UPDATE applications
        SET facts_triaged = facts_revision
        WHERE id IN (
          SELECT n.application_id FROM application_needs_you n
          JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = ? AND n.attempt = a.attempt AND a.state = 'needs_you'
            AND a.posting_closed = 0 AND a.disposition IS NULL AND a.submitted_at IS NULL AND ${UNARCHIVED_APPLICATION}
        )
        AND facts_triaged > facts_revision`).run(task.id);
    }
    sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(task.id);
    changed();
    return queued.length;
  };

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
       WHERE t.resolved_at IS NULL AND ${VISIBLE_NEEDS_YOU_TASK} GROUP BY t.kind`,
    ).all() as Array<{ kind: Exclude<keyof NeedsYouCounts, "siteProfileSteps">; n: number }>)
      value[row.kind] = row.n;
    const { parked, applicationActions } = sql(
      `SELECT (SELECT COUNT(*) FROM needs_you t
               WHERE resolved_at IS NULL AND parked_at IS NOT NULL AND ${VISIBLE_NEEDS_YOU_TASK}) AS parked,
              (SELECT COUNT(*) FROM applications a
               WHERE (${ACTIONABLE_READY_APPLICATION})
                 OR (${IN_SEND_REVIEW})) AS applicationActions`,
    ).get(reviewQueue(sql)) as { parked: number; applicationActions: number };
    if (parked) value.parked = parked;
    if (applicationActions) value.applicationActions = applicationActions;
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
    // The Workbench's own units: its cards and the applications they hold up.
    const { cards, blocked } = readNeedsYouWorkload(store);
    value.cards = cards;
    value.blocked = blocked;
    return NeedsYouCountsSchema.parse(value);
  };
  const savedAnswer = (id: number): SavedFormAnswer | null => {
    const row = sql("SELECT * FROM form_answers WHERE id = ?").get(id) as
      | {
          id: number;
          answer_key: string;
          country: string;
          site_origin: string;
          prompt: string;
          answer: string;
          option_fallback_json: string | null;
          kind: CandidateAnswerKind;
          label: string;
          needs_confirmation: number;
          role_families_json: string;
          proof_entry_ids_json: string;
          input: Task["input"];
          options_json: string;
          updated_at: number;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          key: row.answer_key,
          kind: row.kind,
          label: row.label || row.prompt,
          needsConfirmation: row.needs_confirmation === 1,
          roleFamilies: JSON.parse(row.role_families_json) as string[],
          proofEntryIds: JSON.parse(row.proof_entry_ids_json) as string[],
          prompt: row.prompt,
          answer: row.answer,
          optionFallback: row.option_fallback_json
            ? SavedOptionFallbackSchema.parse(
                JSON.parse(row.option_fallback_json) as unknown,
              )
            : null,
          preview: answerPreview(row.input, row.answer),
          scope: { country: row.country, siteOrigin: row.site_origin },
          input: row.input,
          options: JSON.parse(row.options_json) as string[],
          updatedAt: toIso(row.updated_at),
        }
      : null;
  };

  /**
   * The fallback rule an answer keeps. A rule tries the answer first, so it
   * is stored only with that answer: one given with another first choice is
   * refused, and an answer changed without its rule leaves the rule behind
   * rather than quietly pointing it at the new answer.
   */
  function ruleForAnswer(
    previous: string | null | undefined,
    given: SavedOptionFallback | null | undefined,
    answer: string,
  ): string | null {
    if (given === undefined) {
      const kept = previous
        ? SavedOptionFallbackSchema.parse(JSON.parse(previous) as unknown)
        : null;
      return kept && sameSavedChoice(kept.primary, answer)
        ? JSON.stringify(kept)
        : null;
    }
    if (given && !sameSavedChoice(given.primary, answer))
      throw new Error("A fallback rule must start with the saved answer.");
    return given ? JSON.stringify(given) : null;
  }

  /** Removes the copies of an answer kept to one site, recorded for the answer-change undo. */
  function forgetSiteAnswers(key: string, country: string): number[] {
    const where = "answer_key = ? AND country = ? AND site_origin <> ''";
    const rows = sql(`SELECT id FROM form_answers WHERE ${where}`).all(
      key,
      country,
    ) as { id: number }[];
    for (const row of rows)
      answerChange?.capture({ table: "form_answers", id: row.id });
    sql(`DELETE FROM form_answers WHERE ${where}`).run(key, country);
    return rows.map((row) => row.id);
  }

  function writeAnswer(input: RememberFormAnswerInput): number {
    const value = RememberFormAnswerInputSchema.parse(input);
    value.answer = validateAnswer(
      { input: value.input, options_json: JSON.stringify(value.options) },
      value.answer,
    );
    const previous = sql(
      "SELECT id,option_fallback_json FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ?",
    ).get(value.key, value.scope.country, value.scope.siteOrigin) as
      | { id: number; option_fallback_json: string | null }
      | undefined;
    // Checked before anything is written.
    const rule = ruleForAnswer(
      previous?.option_fallback_json,
      value.optionFallback,
      value.answer,
    );
    if (previous)
      answerChange?.capture({ table: "form_answers", id: previous.id });
    const result =
      sql(`INSERT INTO form_answers(answer_key,country,site_origin,prompt,prompt_key,answer,input,options_json,updated_at,kind,label,role_families_json,proof_entry_ids_json,needs_confirmation)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(answer_key,country,site_origin) DO UPDATE SET
      prompt=excluded.prompt,prompt_key=excluded.prompt_key,answer=excluded.answer,input=excluded.input,options_json=excluded.options_json,updated_at=excluded.updated_at,kind=excluded.kind,label=excluded.label,role_families_json=excluded.role_families_json,proof_entry_ids_json=excluded.proof_entry_ids_json,needs_confirmation=excluded.needs_confirmation RETURNING id`).get(
        value.key,
        value.scope.country,
        value.scope.siteOrigin,
        value.prompt,
        normalizeFormQuestionPrompt(value.prompt),
        value.answer,
        value.input,
        JSON.stringify(value.options),
        Date.now(),
        value.kind,
        value.label || value.prompt,
        JSON.stringify(value.roleFamilies),
        JSON.stringify(value.proofEntryIds),
        value.needsConfirmation ? 1 : 0,
      ) as { id: number };
    if (!previous)
      answerChange?.capture({ table: "form_answers", id: result.id }, null);
    sql("UPDATE form_answers SET option_fallback_json=? WHERE id=?").run(
      rule,
      result.id,
    );
    savedAnswersChanged();
    return result.id;
  }
  function uniqueWaitingTarget(
    task: Task,
    prompt: string,
    answer: string,
  ): boolean {
    const targets =
      sql(`SELECT n.application_id,n.field_key,n.task_id,t.prompt FROM application_needs_you n
      JOIN needs_you t ON t.id=n.task_id JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
      WHERE a.state IN ('needs_you','failed') AND ${UNARCHIVED_APPLICATION} AND t.resolved_at IS NULL AND t.reuse_prompt=1 AND n.application_id IN
        (SELECT application_id FROM application_needs_you WHERE task_id=?)`).all(
        task.id,
      ) as {
        application_id: number;
        field_key: string;
        task_id: number;
        prompt: string;
      }[];
    for (const applicationId of new Set(
      targets.map((target) => target.application_id),
    )) {
      const sameApplication = targets.filter(
        (target) => target.application_id === applicationId,
      );
      const exact = sameApplication.filter(
        (target) =>
          normalizeFormQuestionPrompt(target.prompt) ===
          normalizeFormQuestionPrompt(prompt),
      );
      const matches = exact.length
        ? exact
        : sameApplication.filter((target) =>
            savedQuestionMatches(prompt, target.prompt, answer),
          );
      if (matches.length !== 1 || matches[0]?.task_id !== task.id) return false;
    }
    return true;
  }
  function resolveMatching(
    key: string,
    prompt: string,
    country: string,
    origin: string,
    answer: string,
    answerId: number | undefined,
    exactKeyOnly = false,
    sourceEmployer?: ApplicationEmployerIdentity | null,
    resolveMatch = resolve,
  ): number {
    // Application-model handoffs carry an ask reason and opt out of legacy
    // prompt reuse. The next application run decides what a saved fact answers.
    const waiting = sql(
      `SELECT * FROM needs_you t WHERE kind='question' AND resolved_at IS NULL AND country=? AND site_origin=?
        AND ${SHARED_ANSWER_TARGET}
        AND COALESCE(answer_scope, '') <> 'employer'
        AND (reuse_prompt=1 OR ask_reason_json IS NULL)`,
    ).all(country, origin) as Task[];
    return waiting.reduce((queued, task) => {
      if (
        origin &&
        sourceEmployer &&
        !taskEmployerCompatible(task, sourceEmployer, origin)
      )
        return queued;
      if (
        task.answer_key !== key &&
        (exactKeyOnly ||
          !(
            task.reuse_prompt === 1 &&
            savedQuestionMatches(prompt, task.prompt, answer)
          ))
      )
        return queued;
      if (
        task.reuse_prompt === 1 &&
        (!uniqueWaitingTarget(task, prompt, answer) ||
          !uniquePromptAnswer(
            sql(
              "SELECT * FROM form_answers WHERE country=? AND site_origin=? AND needs_confirmation=0",
            ).all(country, origin) as SavedLookup[],
            task.prompt,
          ))
      )
        return queued;
      let fitted: string;
      try {
        fitted = validateAnswer(task, answer);
      } catch {
        return queued;
      }
      return queued + resolveMatch(task, fitted, "reuse", answerId);
    }, 0);
  }
  interface EmployerAddresses {
    urls: string[];
    observedUrls: string[];
  }
  interface ApplicationEmployerIdentity extends EmployerAddresses {
    strictKey: string | null;
  }
  interface TaskEmployerIdentity extends EmployerAddresses {
    strictKeys: Set<string>;
  }
  function employerIdentityForApplication(
    applicationId: number,
  ): ApplicationEmployerIdentity {
    const row = sql(
      `SELECT a.job_id, j.company, j.url, j.apply_url, a.submission_outcome_json,
              d.execution_json, d.review_json
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       WHERE a.id = ?`,
    ).get(applicationId) as
      | {
          job_id: number;
          company: string;
          url: string;
          apply_url: string | null;
          submission_outcome_json: string | null;
          execution_json: string | null;
          review_json: string | null;
        }
      | undefined;
    if (!row) return { strictKey: null, urls: [], observedUrls: [] };
    const observed = extractObservedApplicationTargetUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.submission_outcome_json,
    });
    return {
      strictKey: strictEmployerKey(row.company),
      urls: [row.apply_url, row.url].filter((u): u is string => Boolean(u)),
      observedUrls: [
        ...observed,
        ...indexedApplyTargetUrlsForJob(sql, row.job_id),
      ],
    };
  }

  function employerIdentityForTask(taskId: number): TaskEmployerIdentity {
    const rows = sql(
      `SELECT DISTINCT a.job_id, j.company, j.url, j.apply_url, a.submission_outcome_json,
              d.execution_json, d.review_json
       FROM application_needs_you n
       JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN application_details d ON d.application_id = a.id
       WHERE n.task_id = ? AND ${UNARCHIVED_APPLICATION}
         AND a.posting_closed = 0
         AND (a.disposition IS NULL OR a.disposition = 'blocked')
         AND a.submitted_at IS NULL`,
    ).all(taskId) as Array<{
      job_id: number;
      company: string;
      url: string;
      apply_url: string | null;
      submission_outcome_json: string | null;
      execution_json: string | null;
      review_json: string | null;
    }>;
    const strictKeys = new Set<string>();
    const urls: string[] = [];
    const observedUrls: string[] = [];
    for (const row of rows) {
      const key = strictEmployerKey(row.company);
      if (key) strictKeys.add(key);
      if (row.apply_url) urls.push(row.apply_url);
      if (row.url) urls.push(row.url);
      observedUrls.push(
        ...extractObservedApplicationTargetUrls({
          executionJson: row.execution_json,
          reviewJson: row.review_json,
          outcomeJson: row.submission_outcome_json,
        }),
        ...indexedApplyTargetUrlsForJob(sql, row.job_id),
      );
    }
    return { strictKeys, urls, observedUrls };
  }

  /**
   * Returns the single verified strict employer identity waiting on `taskId`,
   * or null when no active employer is linked or multiple distinct employers share the task.
   */
  function soleEmployerIdentityForTask(taskId: number): ApplicationEmployerIdentity | null {
    const identity = employerIdentityForTask(taskId);
    if (identity.strictKeys.size !== 1) return null;
    const [strictKey] = [...identity.strictKeys];
    return strictKey
      ? { strictKey, urls: identity.urls, observedUrls: identity.observedUrls }
      : null;
  }

  function taskEmployerCompatible(
    candidate: Pick<Task, "id" | "site_origin">,
    appIdentity: ApplicationEmployerIdentity,
    appSiteOrigin: string,
    requireSameEmployer = false,
  ): boolean {
    if (!appSiteOrigin || !candidate.site_origin) {
      return appSiteOrigin === candidate.site_origin;
    }
    const target = employerIdentityForTask(candidate.id);
    return employerIdentitiesCompatible({
      samePostingUrl: samePostingForEmployers(
        {
          urls: [...appIdentity.urls, ...appIdentity.observedUrls],
          strictKeys: [appIdentity.strictKey],
        },
        {
          urls: [...target.urls, ...target.observedUrls],
          strictKeys: target.strictKeys,
        },
      ),
      appStrictKey: appIdentity.strictKey,
      appUrls: appIdentity.urls,
      appSiteOrigin,
      targetStrictKeys: target.strictKeys,
      targetUrls: target.urls,
      targetSiteOrigin: candidate.site_origin,
      requireSameEmployer,
    });
  }

  function employerKeyDigest(strictKey: string): string {
    return createHash("sha256").update(strictKey).digest("hex").slice(0, 10);
  }

  function resolveSameEmployerExactPrompt(
    task: Task,
    sourceEmployer: ApplicationEmployerIdentity,
    answer: string,
    resolveMatch: typeof resolve,
  ): number {
    const targetPrompt = normalizeFormQuestionPrompt(task.prompt);
    if (!targetPrompt) return 0;
    const targetEligibilityCountry =
      toTask(task).askReason?.eligibilityContext?.country ?? null;
    const waiting = sql(
      `SELECT * FROM needs_you t
       WHERE id <> ? AND kind = 'question' AND reuse_prompt = 1
         AND ${SHARED_ANSWER_TARGET}
         AND resolved_at IS NULL AND COALESCE(answer_scope, '') <> 'employer' AND country = ?`,
    ).all(task.id, task.country) as Task[];
    return waiting.reduce((queued, candidate) => {
      if (
        inputOf(candidate) !== inputOf(task) &&
        !compatibleYesNoFormat(candidate, {
          input: inputOf(task) as NeedsYouTask["input"],
          options: JSON.parse(task.options_json) as string[],
        })
      )
        return queued;
      if (normalizeFormQuestionPrompt(candidate.prompt) !== targetPrompt)
        return queued;
      const candidateEligibilityCountry =
        toTask(candidate).askReason?.eligibilityContext?.country ?? null;
      if (candidateEligibilityCountry !== targetEligibilityCountry)
        return queued;
      if (
        !taskEmployerCompatible(
          candidate,
          sourceEmployer,
          task.site_origin,
          true,
        )
      )
        return queued;
      if (!uniqueWaitingTarget(candidate, task.prompt, answer)) return queued;
      let fitted: string;
      try {
        fitted = validateAnswer(candidate, answer);
      } catch {
        return queued;
      }
      return queued + resolveMatch(candidate, fitted, "reuse");
    }, 0);
  }

  const bulk = createNeedsYouBulk(store, {
    changed,
    get,
    toTask,
    inputOf,
    validateAnswer,
    resolve,
    resolveExactMatches(task, answer, resolveMatch) {
      if (task.reuse_prompt !== 1 || toTask(task).askReason?.eligibilityContext)
        return 0;
      const employer = soleEmployerIdentityForTask(task.id);
      const queued = resolveMatching(
        task.answer_key,
        task.prompt,
        task.country,
        task.site_origin,
        answer,
        undefined,
        true,
        employer,
        resolveMatch,
      );
      return employer
        ? queued +
            resolveSameEmployerExactPrompt(task, employer, answer, resolveMatch)
        : queued;
    },
    writeAnswer,
    forgetSiteAnswers,
    savedAnswersChanged,
  });
  const waitAgain = createWaitAgain(store, {
    changed,
    get,
    inputOf,
    employerOf: employerIdentityForApplication,
    sameEmployer: taskEmployerCompatible,
    employerKeyDigest,
    sameFormat,
    compatibleYesNoQuestion,
    formatDigest,
  });
  const api = {
    counts,
    forApplication(id: number): NeedsYouTask[] {
      return (
        sql(`SELECT DISTINCT t.* FROM application_needs_you n
        JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
        JOIN needs_you t ON t.id = n.task_id
        WHERE a.id = ? AND t.resolved_at IS NULL ORDER BY t.id`).all(
          id,
        ) as Task[]
      ).map(toTask);
    },
    /** Outstanding facts are kept across attempts until the model or person settles them. */
    openFactQuestions(applicationId: number) {
      const rows =
        sql(`SELECT t.*, n.field_key, MAX(n.attempt) AS latest_attempt,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS field_prompt,
          COALESCE(json_extract(n.question_context_json, '$.key'), t.answer_key) AS field_answer_key,
          COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS field_origin,
          COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS field_country,
          COALESCE(
            json_extract(n.question_context_json, '$.askReasonJson'),
            t.ask_reason_json
          ) AS field_ask_reason_json
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id WHERE n.application_id=?
        AND t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
        AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
        GROUP BY t.id, CASE WHEN n.question_context_json IS NOT NULL THEN n.field_key END
        ORDER BY t.id, n.field_key`).all(applicationId) as (Task & {
          field_key: string;
          field_prompt: string;
          field_answer_key: string;
          field_origin: string;
          field_country: string;
          field_ask_reason_json: string | null;
        })[];
      return rows.map((row) => ({
        fieldKey: row.field_key,
        task: toTask({
          ...row,
          prompt: row.field_prompt,
          answer_key: row.field_answer_key,
          site_origin: row.field_origin,
          country: row.field_country,
          ask_reason_json: row.field_ask_reason_json,
        }),
      }));
    },
    /** Open questions from every posting, in their original wording. */
    openQuestions() {
      const tasks = (
        sql(
          `SELECT * FROM needs_you t
           WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
             AND ${VISIBLE_NEEDS_YOU_TASK} AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
           ORDER BY t.id`,
        ).all() as Task[]
      ).map((row) => {
        const {
          id,
          prompt,
          input,
          options,
          scope,
          answerScope,
          profileTarget,
          factKey,
          sameAsTaskId,
          askReason,
        } = toTask(row);
        const eligibility = askReason?.eligibilityContext;
        const country = eligibility?.country || scope.country;
        return {
          id,
          prompt,
          input,
          options,
          siteOrigin: scope.siteOrigin,
          ...(country ? { country } : {}),
          ...(eligibility ? { eligibilityKind: eligibility.kind } : {}),
          ...(askReason?.roleSpecific ? { roleSpecific: true } : {}),
          ...(answerScope ? { answerScope } : {}),
          ...(profileTarget ? { profileTarget } : {}),
          ...(factKey ? { factKey } : {}),
          ...(sameAsTaskId ? { sameAsTaskId } : {}),
          applications: [] as Array<{
            id: number;
            jobId: number;
            title: string;
            company: string;
            location: string;
          }>,
        };
      });
      const byId = new Map(tasks.map((task) => [task.id, task]));
      const links =
        sql(`SELECT DISTINCT t.id AS taskId, a.id, a.job_id AS jobId, j.title, j.company, j.location
        FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id JOIN jobs j ON j.id=a.job_id
        WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
          AND ${UNARCHIVED_APPLICATION} AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
        ORDER BY t.id, a.id`).all() as Array<{
          taskId: number;
          id: number;
          jobId: number;
          title: string;
          company: string;
          location: string;
        }>;
      for (const { taskId, ...application } of links)
        byId.get(taskId)?.applications.push(application);
      return tasks;
    },
    /** Removes stale prior-attempt eligibility confirmation cards superseded by a new attempt. */
    clearPriorEligibilityConflictConfirm(
      applicationId: number,
      attempt: number,
    ) {
      store.transaction(() => {
        const removed = sql(`DELETE FROM application_needs_you
          WHERE application_id=? AND attempt<? AND task_id IN (
            SELECT t.id FROM needs_you t
            WHERE t.kind='question' AND t.resolved_at IS NULL
              AND NOT (${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
          )
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state='running')
          RETURNING task_id`).all(applicationId, attempt, attempt) as {
          task_id: number;
        }[];
        for (const { task_id } of removed)
          sql(`DELETE FROM needs_you_drafts WHERE task_id=? AND EXISTS (
            SELECT 1 FROM needs_you WHERE id=? AND resolved_at IS NOT NULL)`).run(
            task_id,
            task_id,
          );
        if (removed.length) changed();
      });
    },
    /** The model decided these earlier cards no longer need the person. */
    settleFactQuestions(applicationId: number, attempt: number, ids: number[]) {
      if (!ids.length) return;
      store.transaction(() => {
        const removed = sql(`DELETE FROM application_needs_you
          WHERE application_id=? AND attempt<? AND task_id IN (
            SELECT t.id FROM needs_you t JOIN json_each(?) chosen ON chosen.value=t.id
            WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL)
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state='running') RETURNING task_id`).all(
          applicationId,
          attempt,
          JSON.stringify(ids),
          attempt,
        ) as { task_id: number }[];
        for (const { task_id } of removed)
          sql(`DELETE FROM needs_you_drafts WHERE task_id=? AND EXISTS (
            SELECT 1 FROM needs_you WHERE id=? AND resolved_at IS NOT NULL)`).run(
            task_id,
            task_id,
          );
        if (removed.length) changed();
      });
    },
    /** A partial run can wait on cards from a step it has yet to revisit. */
    retainOpenFactQuestions(applicationId: number, attempt: number) {
      store.transaction(() => {
        const result = sql(`UPDATE application_needs_you SET attempt=?
          WHERE application_id=? AND attempt<? AND task_id IN (SELECT t.id FROM needs_you t
            WHERE t.kind='question' AND t.input<>'file' AND t.resolved_at IS NULL
              AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM})
          AND NOT EXISTS (SELECT 1 FROM application_needs_you current
            WHERE current.application_id=application_needs_you.application_id
            AND current.task_id=application_needs_you.task_id AND current.attempt=?)
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_needs_you.application_id
            AND a.attempt=? AND a.state IN ('running','needs_you'))`).run(
          attempt,
          applicationId,
          attempt,
          attempt,
          attempt,
        );
        if (!result.changes) return;
        sql(
          "UPDATE applications SET state='needs_you', updated_at=? WHERE id=?",
        ).run(Date.now(), applicationId);
        changed();
      });
    },
    changeAnswers<T>(work: () => T) {
      return store.transaction(() => {
        const change = undo.begin();
        answerChange = change;
        try {
          const value = work();
          const result = change.finish();
          const answerChanges = undo.changes(result.undoId).map((item) => {
            const row = item.after ?? item.before;
            return SavedFormAnswerChangeSchema.parse({
              id: row?.id,
              prompt: row?.prompt,
              before: item.before?.answer ?? null,
              after: item.after?.answer ?? null,
            });
          });
          return { value, ...result, answerChanges };
        } finally {
          answerChange = null;
        }
      });
    },
    undoAnswerChange: (undoId: number) =>
      store.transaction(() => {
        ensureFactsSnapshot(store);
        const result = undo.undo(undoId);
        if (result.changed) savedAnswersChanged();
        return result;
      }),
    remember(input: RememberFormAnswerInput): SavedFormAnswer {
      return store.transaction(() => {
        const value = RememberFormAnswerInputSchema.parse(input);
        ensureFactsSnapshot(store);
        const id = writeAnswer(value);
        if (!value.needsConfirmation) {
          resolveMatching(
            value.key,
            value.prompt,
            value.scope.country,
            value.scope.siteOrigin,
            value.answer,
            id,
          );
          bulk.recheckLinked(
            null,
            [{ answer_key: value.key, country: value.scope.country }],
            [],
            value.scope.siteOrigin,
          );
        }
        changed();
        return savedAnswer(id)!;
      });
    },
    details(id: number): NeedsYouDetails | null {
      const task = get(id);
      if (!task || task.resolved_at !== null) return null;
      // A browser step's page check is pending for each application whose
      // current attempt was handed back and not yet claimed by Apply.
      const rows =
        sql(`SELECT DISTINCT a.id, a.job_id AS jobId, j.title, j.company, j.location, COALESCE(a.disposition,a.state) AS state,
          (? <> 'question' AND a.state='needs_you' AND d.access_recheck IS 2) AS checkPending
        FROM application_needs_you n JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
        LEFT JOIN application_details d ON d.application_id = a.id AND d.attempt = a.attempt
        WHERE n.task_id = ? AND n.attempt = a.attempt AND ${UNARCHIVED_APPLICATION}
          AND (a.state IN ('needs_you','failed') OR (? <> 'question' AND a.state IN ('queued','running')))
        ORDER BY a.id`).all(task.kind, id, task.kind) as Array<
          Omit<NeedsYouDetails["applications"][number], "checkPending"> & {
            checkPending: number;
          }
        >;
      const applications: NeedsYouDetails["applications"] = rows.map(
        ({ checkPending, ...application }) =>
          checkPending ? { ...application, checkPending: true } : application,
      );
      const draft = sql(
        "SELECT answer, remember, revision, workbench_json FROM needs_you_drafts WHERE task_id = ?",
      ).get(id);
      const prior =
        task.kind === "question"
          ? priorDecisions
              .forQuestions([
                {
                  ...task,
                  fields: (
                    sql(`SELECT DISTINCT j.company,
                        json_extract(n.question_context_json, '$.options') AS options_json
                      FROM application_needs_you n JOIN applications a ON a.id = n.application_id
                      JOIN jobs j ON j.id = a.job_id
                      WHERE n.task_id = ? AND n.attempt = a.attempt AND ${UNARCHIVED_APPLICATION}`).all(id) as Array<{
                      company: string;
                      options_json: string | null;
                    }>
                  ),
                },
              ])
              .get(id)
          : undefined;
      return {
        task: bulk.withEligibilityChoice(toTask(task)),
        applications,
        ...(applications.some((application) => application.checkPending)
          ? { checkPending: true }
          : {}),
        ...(prior?.length ? { priorDecisions: prior } : {}),
        draft: draft ? readNeedsYouDraft(draft) : null,
      };
    },
    saveDraft(input: SaveNeedsYouDraftInput): SaveNeedsYouDraftResult {
      const value = SaveNeedsYouDraftInputSchema.parse(input);
      return store.transaction(() => {
        const task = get(value.id);
        const draft = sql(
          "SELECT revision FROM needs_you_drafts WHERE task_id = ?",
        ).get(value.id) as { revision: number } | undefined;
        const revision = draft?.revision ?? 0;
        if (
          !task ||
          task.resolved_at !== null ||
          task.kind !== "question" ||
          revision !== value.revision
        )
          return { saved: false, revision };
        // A cleared Workbench answer releases any pending recheck. All items
        // can also save a scope choice before the person starts typing.
        if (value.workbench && !value.answer.trim()) {
          sql("DELETE FROM needs_you_drafts WHERE task_id=?").run(value.id);
          if (draft) changed();
          return { saved: true, revision: 0 };
        }
        sql(`INSERT INTO needs_you_drafts(task_id,answer,remember,revision,workbench_json) VALUES(?,?,?,?,?)
          ON CONFLICT(task_id) DO UPDATE SET answer=excluded.answer,remember=excluded.remember,revision=excluded.revision,workbench_json=excluded.workbench_json`).run(
          value.id,
          value.answer,
          value.remember ? 1 : 0,
          revision + 1,
          value.workbench ? JSON.stringify(value.workbench) : null,
        );
        return { saved: true, revision: revision + 1 };
      });
    },
    savedAnswer,
    /** Original application locations linked to an old answer; no Profile history is inferred. */
    answerApplications(
      answerId: number,
    ): Array<{ jobId: number; location: string }> {
      return sql(`SELECT DISTINCT j.id AS jobId,j.location FROM form_answers f
        JOIN needs_you t ON t.answer_key=f.answer_key AND t.prompt=f.prompt AND t.answer IS NOT NULL
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id JOIN jobs j ON j.id=a.job_id
        WHERE f.id=? AND t.country=f.country AND t.site_origin=f.site_origin AND COALESCE(t.answer_scope, '') <> 'employer'`).all(
        answerId,
      ) as Array<{ jobId: number; location: string }>;
    },
    getAnswerByKey(input: SavedFormAnswerKey): SavedFormAnswer | null {
      const { key, scope } = SavedFormAnswerKeySchema.parse(input);
      const row = sql(
        "SELECT id FROM form_answers WHERE answer_key=? AND country=? AND site_origin=?",
      ).get(key, scope.country, scope.siteOrigin) as { id: number } | undefined;
      return row ? savedAnswer(row.id) : null;
    },
    validateSelection(input: NeedsYouSelectionQuery) {
      const { tab, ids, text, kind, employer } =
        NeedsYouSelectionQuerySchema.parse(input);
      const table = tab === "tasks" ? "needs_you t" : "form_answers";
      const existing = selectionFilter(store, tab, "", null, "");
      const matching = selectionFilter(store, tab, text, kind, employer);
      const read = ({ where, params }: ReturnType<typeof selectionFilter>) =>
        (
          sql(
            `SELECT id FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) AND ${where}`,
          ).all(JSON.stringify(ids), ...params) as { id: number }[]
        ).map((row) => row.id);
      return { existingIds: read(existing), matchingIds: read(matching) };
    },
    listAnswers(input: SavedFormAnswersQuery = {}): SavedFormAnswersPage {
      const query = SavedFormAnswersQuerySchema.parse(input);
      const countsNow = counts();
      const filter = selectionFilter(store, "saved", query.text, null);
      const where =
        query.siteScoped === undefined
          ? filter.where
          : `${filter.where} AND site_origin ${query.siteScoped ? "<>" : "="} ''`;
      const { params } = filter;
      const records =
        sql(`SELECT id,answer_key,kind,label,needs_confirmation,prompt,CASE input WHEN 'multi_choice' THEN answer ELSE substr(answer,1,140) END AS preview,country,site_origin,input,options_json,updated_at
        FROM form_answers WHERE ${where} AND (? = 0 OR id < ?) ORDER BY id DESC LIMIT ?`).all(
          ...params,
          query.after,
          query.after,
          query.limit + 1,
        ) as Array<{
          id: number;
          answer_key: string;
          kind: CandidateAnswerKind;
          label: string;
          needs_confirmation: number;
          prompt: string;
          preview: string;
          country: string;
          site_origin: string;
          input: Task["input"];
          options_json: string;
          updated_at: number;
        }>;
      const total =
        query.text || query.siteScoped !== undefined
          ? (
              sql(
                `SELECT count(*) AS n FROM (SELECT id FROM form_answers WHERE ${where} LIMIT ?)`,
              ).get(...params, totalCap + 1) as { n: number }
            ).n
          : countsNow.saved;
      const rows = records.slice(0, query.limit).map((row) => ({
        id: row.id,
        key: row.answer_key,
        kind: row.kind,
        label: row.label || row.prompt,
        needsConfirmation: row.needs_confirmation === 1,
        prompt: row.prompt,
        preview: answerPreview(row.input, row.preview),
        scope: { country: row.country, siteOrigin: row.site_origin },
        input: row.input,
        options: JSON.parse(row.options_json) as string[],
        updatedAt: toIso(row.updated_at),
      }));
      return {
        rows,
        nextCursor: records.length > query.limit ? rows.at(-1)!.id : null,
        total: Math.min(total, totalCap),
        totalCapped: total > totalCap,
      };
    },
    saveAnswer(input: SaveFormAnswerInput): boolean {
      const value = SaveFormAnswerInputSchema.parse(input);
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const previous = sql(
          "SELECT input,options_json,answer_key,prompt,prompt_key,country,site_origin,option_fallback_json FROM form_answers WHERE id = ?",
        ).get(value.id) as
          | (Pick<
              Task,
              | "input"
              | "options_json"
              | "answer_key"
              | "prompt"
              | "prompt_key"
              | "country"
              | "site_origin"
            > & { option_fallback_json: string | null })
          | undefined;
        if (!previous) return false;
        answerChange?.capture({ table: "form_answers", id: value.id });
        const answer = validateAnswer(previous, value.answer);
        const rule = ruleForAnswer(
          previous.option_fallback_json,
          value.optionFallback,
          answer,
        );
        sql(
          "UPDATE form_answers SET answer = ?, needs_confirmation = 0, updated_at = ? WHERE id = ?",
        ).run(answer, Date.now(), value.id);
        sql("UPDATE form_answers SET option_fallback_json=? WHERE id=?").run(
          rule,
          value.id,
        );
        savedAnswersChanged();
        resolveMatching(
          previous.answer_key,
          previous.prompt,
          previous.country,
          previous.site_origin,
          answer,
          value.id,
        );
        bulk.recheckLinked(null, [previous], [], previous.site_origin);
        changed();
        return true;
      });
    },
    forgetAnswers(input: ForgetFormAnswersInput): number {
      const selection = ForgetFormAnswersInputSchema.parse(input);
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const match =
          "filter" in selection ? matchText(selection.filter.text) : "";
        const where =
          "ids" in selection
            ? "id IN (SELECT value FROM json_each(?))"
            : `${selection.filter.text && !match ? "0" : "1"} AND id NOT IN (SELECT value FROM json_each(?))${match ? " AND id IN (SELECT rowid FROM form_answers_text WHERE form_answers_text MATCH ?)" : ""}`;
        const params = [
          JSON.stringify("ids" in selection ? selection.ids : selection.except),
          ...(match ? [match] : []),
        ];
        const selected = sql(`SELECT id FROM form_answers WHERE ${where}`).all(
          ...params,
        ) as { id: number }[];
        if (!selected.length) return 0;
        for (const row of selected)
          answerChange?.capture({ table: "form_answers", id: row.id });
        const ids = JSON.stringify(selected.map((row) => row.id));
        const now = Date.now();
        sql(`INSERT OR IGNORE INTO forgotten_form_answer_sources(task_id, answer_id, withdrawn_at)
          SELECT task_id, json_extract(question_context_json, '$.resolvedByAnswerId'), ?
          FROM application_needs_you
          WHERE json_extract(question_context_json, '$.resolvedByAnswerId')
            IN (SELECT value FROM json_each(?))`).run(now, ids);
        // Older bulk saves copied one reply under several keys. Preserve
        // the withdrawal on the original local copy as well, even if a job
        // is waiting for a different answer. Never follow same_as links,
        // change answers kept to one role/employer, or infer from wording.
        sql(`INSERT OR IGNORE INTO forgotten_form_answer_sources(task_id, answer_id, withdrawn_at)
          SELECT t.id, f.id, ? FROM form_answers f JOIN needs_you t
            ON t.answer_key=f.answer_key AND t.country=f.country AND t.answer=f.answer
           AND (f.site_origin=t.site_origin OR f.site_origin='')
          WHERE f.id IN (SELECT value FROM json_each(?)) AND f.needs_confirmation=0
            AND t.kind='question' AND t.resolved_at IS NOT NULL AND t.input<>'file'
            AND (t.answer_scope='global' OR (COALESCE(t.answer_scope,'')=''
              AND f.site_origin=t.site_origin AND f.prompt=t.prompt))
            AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id=t.id
              AND json_extract(n.question_context_json, '$.resolvedByAnswerId') IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM form_answers other WHERE other.answer_key=t.answer_key
              AND other.country=t.country AND other.site_origin=t.site_origin
              AND other.id NOT IN (SELECT value FROM json_each(?)))`).run(now, ids, ids);
        const result = sql(
          "DELETE FROM form_answers WHERE id IN (SELECT value FROM json_each(?))",
        ).run(ids);
        if (result.changes) {
          savedAnswersChanged();
          changed();
        }
        return Number(result.changes);
      });
    },
    /** Read only visible questions. The same fact may fill numeric, text or choice controls. */
    answersForQuestions(
      applicationId: number,
      questions: readonly FormAnswerLookup[],
      siteOrigin: string,
    ): FormAnswerMatch[] {
      const origin = FormAnswerScopeSchema.parse({ siteOrigin }).siteOrigin;
      const savedRows = sql(
        `SELECT * FROM form_answers WHERE needs_confirmation=0 AND site_origin IN ('',?)
          AND (country='' OR country IN (SELECT value FROM json_each(?)))
          ORDER BY (site_origin=?) DESC,updated_at DESC,id DESC`,
      ).all(
        origin,
        JSON.stringify(questions.map((question) => question.country)),
        origin,
      ) as SavedLookup[];
      const localRows = sql(
        `SELECT DISTINCT t.id,
          CASE WHEN e.scope = 'withdrawn' OR w.task_id IS NOT NULL
            THEN NULL ELSE ${EFFECTIVE_ANSWER} END AS answer, t.country,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
          COALESCE(json_extract(n.question_context_json, '$.key'), t.answer_key) AS answer_key,
          COALESCE(json_extract(n.question_context_json, '$.reusePrompt'), t.reuse_prompt) AS reuse_prompt
          FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          ${EMPLOYER_ANSWER_EDIT_JOIN}
          LEFT JOIN forgotten_form_answer_sources w ON w.task_id=t.id
          WHERE n.application_id=? AND t.kind='question' ORDER BY t.id DESC`,
      ).all(applicationId) as Array<{
        id: number;
        prompt: string;
        answer: string | null;
        answer_key: string;
        country: string;
        reuse_prompt: number;
      }>;
      return questions.flatMap<FormAnswerMatch>((question) => {
        const relevantLocal = localRows.filter(
          (row) =>
            (!question.country ||
              !row.country ||
              row.country === question.country) &&
            (row.answer_key === question.key ||
              (question.reusePrompt &&
                row.reuse_prompt === 1 &&
                savedQuestionMatches(
                  row.prompt,
                  question.prompt,
                  row.answer ?? "",
                ))),
        );
        const exactLocal =
          relevantLocal.find(
            (row) => row.answer !== null && row.answer_key === question.key,
          ) ??
          relevantLocal.find(
            (row) =>
              row.answer !== null &&
              (question.reusePrompt
                ? normalizeFormQuestionPrompt(row.prompt) ===
                  normalizeFormQuestionPrompt(question.prompt)
                : row.answer_key === question.key),
          );
        const local =
          exactLocal ??
          uniquePromptAnswer(
            relevantLocal.filter(
              (row): row is typeof row & { answer: string } =>
                row.answer !== null,
            ),
            question.prompt,
          );
        // An open task is not an answer and cannot hide an answered task or
        // a remembered answer. Conflicting actual answers remain ambiguous.
        if (relevantLocal.some((row) => row.answer !== null) && !local)
          return [];
        let eligible = savedRows.filter(
          (row) =>
            (row.country === "" || row.country === question.country) &&
            (row.answer_key === question.key ||
              (question.reusePrompt &&
                savedQuestionMatches(row.prompt, question.prompt, row.answer))),
        );
        const exactKeys = eligible.filter(
          (row) => row.answer_key === question.key,
        );
        if (exactKeys.length) eligible = exactKeys;
        if (
          question.country &&
          eligible.some((row) => row.country === question.country)
        )
          eligible = eligible.filter((row) => row.country === question.country);
        if (eligible.some((row) => row.site_origin === origin))
          eligible = eligible.filter((row) => row.site_origin === origin);
        const saved =
          eligible.find((row) => row.answer_key === question.key) ??
          (question.reusePrompt
            ? uniquePromptAnswer(eligible, question.prompt)
            : eligible[0]);
        if (
          local?.answer != null &&
          (!saved?.option_fallback_json || saved.answer !== local.answer)
        )
          return [
            {
              id: `application:${local.id}`,
              key: question.key,
              prompt:
                local.answer_key === question.key
                  ? question.prompt
                  : local.prompt,
              answer: local.answer,
              local: true,
            },
          ];
        if (!saved) return [];
        if (question.reusePrompt && saved.answer_key !== question.key) {
          const exactTargets = questions.filter(
            (target) =>
              normalizeFormQuestionPrompt(target.prompt) ===
              normalizeFormQuestionPrompt(saved.prompt),
          );
          const targets = exactTargets.length
            ? exactTargets
            : questions.filter(
                (target) =>
                  target.reusePrompt &&
                  savedQuestionMatches(
                    saved.prompt,
                    target.prompt,
                    saved.answer,
                  ),
              );
          if (targets.length !== 1 || targets[0] !== question) return [];
        }
        return [
          {
            id: `saved:${saved.id}`,
            key: question.key,
            prompt:
              saved.answer_key === question.key
                ? question.prompt
                : saved.prompt,
            answer: saved.answer,
            local: false,
            optionFallback: saved.option_fallback_json
              ? SavedOptionFallbackSchema.parse(
                  JSON.parse(saved.option_fallback_json) as unknown,
                )
              : null,
            kind: saved.kind,
            roleFamilies: JSON.parse(saved.role_families_json) as string[],
            proofEntryIds: JSON.parse(saved.proof_entry_ids_json) as string[],
          },
        ];
      });
    },
    /** Full, current reusable question/answer pairs for semantic comparison.
     * Selection, scope, drafts and option identity remain repository-owned. */
    questionReuseCandidates(): {
      task: NeedsYouTask;
      answers: SavedFormAnswer[];
      applications: number[];
    }[] {
      const tasks = sql(`SELECT DISTINCT t.* FROM needs_you t
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
        WHERE t.kind='question' AND t.reuse_prompt=1 AND t.resolved_at IS NULL
          AND a.state IN ('needs_you','failed') AND ${SHARED_ANSWER_TARGET}
        ORDER BY t.id`).all() as Task[];
      return tasks.flatMap((row) => {
        const task = toTask(row);
        const answers = (
          sql(`SELECT id FROM form_answers WHERE needs_confirmation=0
          AND country=? AND site_origin=? ORDER BY id`).all(
            row.country,
            row.site_origin,
          ) as { id: number }[]
        )
          .map(({ id }) => savedAnswer(id))
          .filter((answer): answer is SavedFormAnswer => answer !== null);
        // An exact answer refused by this attempt is not silently overridden.
        if (answers.some((answer) => answer.key === task.key)) return [];
        const applications =
          sql(`SELECT DISTINCT n.application_id AS id FROM application_needs_you n
          JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
          WHERE n.task_id=? AND a.state IN ('needs_you','failed') AND ${UNARCHIVED_APPLICATION}
          ORDER BY n.application_id`).all(row.id) as {
            id: number;
          }[];
        return answers.length
          ? [
              {
                task,
                answers,
                applications: applications.map(({ id }) => id),
              },
            ]
          : [];
      });
    },
    /** Resolve only a still-identical snapshot checked outside the transaction. */
    resolveQuestionReuse(input: {
      snapshot: string;
      matches: { taskId: number; answerId: number; answer: string }[];
    }): number {
      return store.transaction(() => {
        const current = this.questionReuseCandidates();
        if (JSON.stringify(current) !== input.snapshot) return 0;
        let queued = 0;
        for (const match of input.matches) {
          const candidate = current.find(
            (entry) => entry.task.id === match.taskId,
          );
          const saved = candidate?.answers.find(
            (entry) => entry.id === match.answerId,
          );
          const task = get(match.taskId);
          if (!candidate || !saved || !task || task.resolved_at !== null)
            continue;
          let answer: string;
          try {
            answer = validateAnswer(task, match.answer);
          } catch {
            continue;
          }
          queued += resolve(task, answer, "reuse", saved.id);
        }
        return queued;
      });
    },
    /** Reuse saved human answers for older exact-key handovers, without overriding an exact refusal. */
    reconcileSavedQuestions(): number {
      return store.transaction(() => {
        const waiting = sql(`SELECT DISTINCT t.* FROM needs_you t
          JOIN application_needs_you n ON n.task_id=t.id
          JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
          WHERE t.kind='question' AND t.reuse_prompt=1 AND t.resolved_at IS NULL AND a.state IN ('needs_you','failed')
            AND ${SHARED_ANSWER_TARGET}`).all() as Task[];
        let queued = 0;
        for (const task of waiting) {
          const scopeSaved = sql(`SELECT * FROM form_answers
            WHERE needs_confirmation=0 AND country=? AND site_origin=? ORDER BY updated_at DESC,id DESC`).all(
            task.country,
            task.site_origin,
          ) as SavedLookup[];
          const exactKeySaved = scopeSaved.find(
            (entry) => entry.answer_key === task.answer_key,
          );
          if (
            !exactKeySaved ||
            !uniquePromptAnswer([exactKeySaved], task.prompt) ||
            !uniquePromptAnswer(scopeSaved, task.prompt) ||
            normalizeFormQuestionPrompt(exactKeySaved.prompt) ===
              normalizeFormQuestionPrompt(task.prompt)
          )
            continue;
          if (
            !uniqueWaitingTarget(
              task,
              exactKeySaved.prompt,
              exactKeySaved.answer,
            )
          )
            continue;
          let answer: string;
          try {
            answer = validateAnswer(task, exactKeySaved.answer);
          } catch {
            continue;
          }
          queued += resolve(task, answer, "reuse", exactKeySaved.id);
        }
        return queued;
      });
    },
    findAnswer: (key: string, scope: Partial<FormAnswerScope> = {}) =>
      findAnswerRecord(key, scope)?.answer ?? null,

    request(
      input: RequestNeedsYouInput,
      options: { reuseAnswers?: boolean; degradeOnConflict?: boolean } = {},
    ): RequestNeedsYouResult {
      // After a run, duplicates named without a surviving question (the run
      // result allows it) cannot merge: keep the question on its own instead
      // of failing the whole batch. During a run the schema still refuses it.
      const value = RequestNeedsYouInputSchema.parse(
        options.degradeOnConflict &&
          input.consolidateQuestionIds?.length &&
          input.existingQuestionId === undefined
          ? { ...input, consolidateQuestionIds: undefined }
          : input,
      );
      if (value.askReason?.eligibilityContext?.country)
        value.scope.country = value.askReason.eligibilityContext.country;
      const degrade = options.degradeOnConflict === true;
      if (value.kind === "question")
        value.prompt = stripSelectPlaceholderSuffix(
          cleanFormQuestionPrompt(value.prompt) || value.prompt,
        );
      return store.transaction(() => {
        const application = sql(
          "SELECT state, attempt, job_id FROM applications WHERE id = ?",
        ).get(value.applicationId) as
          | { state: string; attempt: number; job_id: number }
          | undefined;
        if (
          !application ||
          application.attempt !== value.attempt ||
          !["running", "needs_you", "ready"].includes(application.state)
        )
          return { status: "stale" };
        if (value.pageUrl || value.blockedUrl) {
          recordObservedUrlsForJob(sql, application.job_id, [
            value.pageUrl,
            value.blockedUrl,
          ]);
        }

        if (
          value.kind === "question" &&
          options.reuseAnswers !== false &&
          !value.consolidateQuestionIds?.length
        ) {
          let previous = asCorrected(
            sql(
              `SELECT t.* FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
               WHERE n.application_id = ? AND t.kind = 'question' AND t.answer_key = ?
                 AND t.country = ? AND t.site_origin = ? AND t.answer IS NOT NULL
               ORDER BY t.id DESC LIMIT 1`,
            ).get(
              value.applicationId,
              value.key,
              value.scope.country,
              value.scope.siteOrigin,
            ) as Task | undefined,
          );
          if (!previous && value.reusePrompt) {
            const matching = (
              sql(`SELECT t.* FROM needs_you t JOIN application_needs_you n ON n.task_id=t.id
              WHERE n.application_id=? AND t.kind='question' AND t.country=? AND t.site_origin=?
                AND t.answer IS NOT NULL ORDER BY t.id DESC`).all(
                value.applicationId,
                value.scope.country,
                value.scope.siteOrigin,
              ) as Task[]
            )
              .map(asCorrected)
              .filter(
                (candidate): candidate is Task & { answer: string } =>
                  candidate?.answer != null,
              )
              .filter(
              (candidate) =>
                candidate.reuse_prompt === 1 &&
                (sameFormat(candidate, value) ||
                  compatibleYesNoQuestion(candidate, value)) &&
                savedQuestionMatches(
                  candidate.prompt,
                  value.prompt,
                  candidate.answer,
                ),
            );
            const exact = matching.filter(
              (candidate) =>
                normalizeFormQuestionPrompt(candidate.prompt) ===
                normalizeFormQuestionPrompt(value.prompt),
            );
            previous =
              uniquePromptAnswer(
                exact.length ? exact : matching,
                value.prompt,
              ) ?? undefined;
          }
          if (previous?.answer !== undefined && previous?.answer !== null) {
            if (
              !sameFormat(previous, value) &&
              !compatibleYesNoQuestion(previous, value)
            ) {
              if (!degrade)
                throw new Error(
                  "A shared question key must use the same answer format.",
                );
            } else {
              try {
                const answer = validateAnswer(
                  {
                    input: value.input,
                    options_json: JSON.stringify(value.options),
                  },
                  previous.answer,
                );
                link(value, previous.id);
                return { status: "answered", answer };
              } catch {
                // A text answer other than Yes/No does not answer native choices.
              }
            }
          }
          // An answer the person gave for every site reaches this site too,
          // as Apply's own lookup reads it. One kept to this site comes first.
          const everySite =
            !!value.scope.siteOrigin &&
            value.answerScope !== "employer" &&
            reusableAnswerCountry(value) !== null;
          const promptRows = (siteOrigin: string) =>
            sql(
              `SELECT * FROM form_answers WHERE country=? AND site_origin=? AND needs_confirmation=0 ORDER BY updated_at DESC,id DESC`,
            ).all(value.scope.country, siteOrigin) as SavedLookup[];
          const siteRows = value.reusePrompt
            ? promptRows(value.scope.siteOrigin)
            : [];
          const saved = value.reusePrompt
            ? everySite &&
              !siteRows.some((row) =>
                savedQuestionMatches(row.prompt, value.prompt, row.answer),
              )
              ? uniquePromptAnswer(promptRows(""), value.prompt)
              : uniquePromptAnswer(siteRows, value.prompt)
            : (findAnswerRecord(value.key, value.scope) ??
              (everySite
                ? findAnswerRecord(value.key, { country: value.scope.country })
                : null));
          if (saved) {
            if (!value.reusePrompt && !sameFormat(saved, value)) {
              if (!degrade)
                throw new Error(
                  "A shared question key must use the same answer format.",
                );
            } else {
              try {
                const answer = validateAnswer(
                  {
                    input: value.input,
                    options_json: JSON.stringify(value.options),
                  },
                  saved.answer,
                );
                return { status: "answered", answer };
              } catch {
                /* A remembered answer must still fit this form's own choices. */
              }
            }
          }
        }

        if (value.kind !== "question" && !value.scope.siteOrigin)
          throw new Error("A browser access task needs a site origin.");
        const taskKey =
          value.kind === "question"
            ? value.key
            : applicationAccessKey(value.applicationId, value.fieldKey);
        let effectiveExistingQuestionId = value.existingQuestionId;
        let effectiveConsolidateQuestionIds = value.consolidateQuestionIds;
        const incomingScope = effectiveTaskCountryScope(
          value.scope.country,
          value.askReason,
        );
        const named =
          value.kind === "question" && effectiveExistingQuestionId
            ? get(effectiveExistingQuestionId)
            : undefined;
        const explicit =
          named?.kind === "question" &&
          named.resolved_at === null &&
          effectiveTaskCountryScope(
            named.country,
            toTask(named).askReason,
            named.id,
          ) === incomingScope &&
          (sameFormat(named, value) || compatibleYesNoFormat(named, value))
            ? named
            : undefined;
        // After the run, a link that cannot hold (no open survivor in a
        // compatible format, or duplicates named without one) is dropped and
        // the question is kept on its own; the run already ended.
        if (!explicit && degrade) {
          effectiveExistingQuestionId = undefined;
          effectiveConsolidateQuestionIds = undefined;
        }
        if (effectiveConsolidateQuestionIds?.length && !explicit)
          throw new Error(
            "The surviving Needs you question must be open and use a compatible answer format.",
          );
        const baseEmployer =
          value.kind === "question"
            ? employerIdentityForApplication(value.applicationId)
            : { strictKey: null, urls: [], observedUrls: [] };
        const appEmployer =
          value.kind === "question" && (value.pageUrl || value.blockedUrl)
            ? {
                ...baseEmployer,
                observedUrls: [
                  ...baseEmployer.observedUrls,
                  ...[value.pageUrl, value.blockedUrl].filter(
                    (u): u is string => Boolean(u),
                  ),
                ],
              }
            : baseEmployer;
        let effectiveTaskKey = taskKey;
        let task =
          explicit ??
          ((value.kind === "question"
            ? sql(`SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
              AND site_origin = ? AND resolved_at IS NULL`).get(
                value.kind,
                value.key,
                value.scope.country,
                value.scope.siteOrigin,
              )
            : sql(`SELECT * FROM needs_you WHERE answer_key=? AND country=? AND site_origin=?
              AND kind<>'question' AND resolved_at IS NULL`).get(
                taskKey,
                value.scope.country,
                value.scope.siteOrigin,
              )) as Task | undefined);
        // Employer-scoped questions must never merge across distinct employers,
        // even on a generic board or shared agency intake URL whose listing
        // URLs do not name either company.
        const needsSameEmployer = (candidate: Pick<Task, "answer_scope">) =>
          value.answerScope === "employer" ||
          candidate.answer_scope === "employer";
        // Never merge two different employers on a shared ATS host (e.g.
        // boards.greenhouse.io) even when both forms emit the same answer_key.
        if (
          task &&
          !explicit &&
          value.kind === "question" &&
          value.scope.siteOrigin &&
          !taskEmployerCompatible(
            task,
            appEmployer,
            value.scope.siteOrigin,
            needsSameEmployer(task),
          )
        ) {
          if (appEmployer.strictKey) {
            effectiveTaskKey = `${value.key}:emp:${employerKeyDigest(appEmployer.strictKey)}`;
            const employerTask = sql(
              `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
            ).get(
              value.kind,
              effectiveTaskKey,
              value.scope.country,
              value.scope.siteOrigin,
            ) as Task | undefined;
            task =
              employerTask &&
              taskEmployerCompatible(
                employerTask,
                appEmployer,
                value.scope.siteOrigin,
                needsSameEmployer(employerTask),
              )
                ? employerTask
                : undefined;
          } else {
            effectiveTaskKey = `${value.key}:app:${value.applicationId}`;
            task = sql(
              `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
            ).get(
              value.kind,
              effectiveTaskKey,
              value.scope.country,
              value.scope.siteOrigin,
            ) as Task | undefined;
          }
        }
        if (
          !task &&
          value.kind === "question" &&
          value.reusePrompt &&
          (options.reuseAnswers !== false || value.scope.siteOrigin)
        ) {
          const alternatives = sql(
            `SELECT * FROM needs_you t WHERE kind='question' AND reuse_prompt=1 AND resolved_at IS NULL AND country=? AND site_origin=?
              AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id=t.id AND n.application_id=? AND n.attempt=? AND n.field_key<>?) ORDER BY id`,
          ).all(
            value.scope.country,
            value.scope.siteOrigin,
            value.applicationId,
            value.attempt,
            value.fieldKey,
          ) as Task[];
          task = alternatives.find(
            (candidate) =>
              (!value.scope.siteOrigin ||
                taskEmployerCompatible(
                  candidate,
                  appEmployer,
                  value.scope.siteOrigin,
                  needsSameEmployer(candidate),
                )) &&
              sameFormat(candidate, value) &&
              (options.reuseAnswers === false
                ? normalizeFormQuestionPrompt(candidate.prompt) ===
                  normalizeFormQuestionPrompt(value.prompt)
                : savedQuestionMatches(candidate.prompt, value.prompt)),
          );
        }
        // A field can redraw as a native Yes/No choice on the same application.
        if (!task && value.kind === "question" && value.reusePrompt)
          task = (
            sql(`SELECT * FROM needs_you WHERE kind='question' AND reuse_prompt=1
            AND resolved_at IS NULL AND country=? AND site_origin=? ORDER BY id`).all(
              value.scope.country,
              value.scope.siteOrigin,
            ) as Task[]
          ).find(
            (candidate) =>
              (!value.scope.siteOrigin ||
                taskEmployerCompatible(
                  candidate,
                  appEmployer,
                  value.scope.siteOrigin,
                  needsSameEmployer(candidate),
                )) &&
              compatibleYesNoQuestion(candidate, value),
          );
        // Deduplicate sibling postings for the same verified employer across
        // ATS host variants when exact normalized prompt & format match.
        if (
          !task &&
          value.kind === "question" &&
          value.reusePrompt &&
          value.scope.siteOrigin &&
          (appEmployer.strictKey || appEmployer.urls.length > 0 || appEmployer.observedUrls.length > 0)
        ) {
          const normalizedPrompt = normalizeFormQuestionPrompt(value.prompt);
          if (normalizedPrompt) {
            const employerAlternatives = sql(
              `SELECT * FROM needs_you t
               WHERE kind = 'question' AND reuse_prompt = 1 AND resolved_at IS NULL AND country = ?
                 AND site_origin <> ''
                 AND NOT EXISTS (
                   SELECT 1 FROM application_needs_you n
                   WHERE n.task_id = t.id AND n.application_id = ? AND n.attempt = ? AND n.field_key <> ?
                 )
               ORDER BY id`,
            ).all(
              value.scope.country,
              value.applicationId,
              value.attempt,
              value.fieldKey,
            ) as Task[];
            task = employerAlternatives.find(
              (candidate) =>
                (sameFormat(candidate, value) ||
                  compatibleYesNoQuestion(candidate, value)) &&
                normalizeFormQuestionPrompt(candidate.prompt) ===
                  normalizedPrompt &&
                taskEmployerCompatible(
                  candidate,
                  appEmployer,
                  value.scope.siteOrigin,
                  needsSameEmployer(candidate),
                ),
            );
          }
        }
        if (task && value.kind !== "question") {
          sql(
            `UPDATE needs_you SET kind=?,prompt=?,blocked_url=?,page_url=? WHERE id=?`,
          ).run(
            value.kind,
            value.prompt,
            value.blockedUrl ?? null,
            value.pageUrl ?? null,
            task.id,
          );
          task = get(task.id)!;
        }
        let shouldUpgradeTaskToBoolean = false;
        if (task && !sameFormat(task, value)) {
          if (
            (explicit && compatibleYesNoFormat(task, value)) ||
            compatibleYesNoQuestion(task, value)
          ) {
            // Native choices validate both renderings. Never downgrade them to text.
            if (value.input === "boolean") shouldUpgradeTaskToBoolean = true;
          } else if (degrade && value.kind === "question") {
            effectiveExistingQuestionId = undefined;
            effectiveConsolidateQuestionIds = undefined;
            effectiveTaskKey = `${effectiveTaskKey}:fmt:${formatDigest(value)}`;
            const disambiguated = sql(
              `SELECT * FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ?
                AND site_origin = ? AND resolved_at IS NULL`,
            ).get(
              value.kind,
              effectiveTaskKey,
              value.scope.country,
              value.scope.siteOrigin,
            ) as Task | undefined;
            task =
              disambiguated &&
              (!value.scope.siteOrigin ||
                taskEmployerCompatible(
                  disambiguated,
                  appEmployer,
                  value.scope.siteOrigin,
                  needsSameEmployer(disambiguated),
                )) &&
              (sameFormat(disambiguated, value) ||
                compatibleYesNoFormat(disambiguated, value))
                ? disambiguated
                : undefined;
          } else
            throw new Error(
              "A shared question key must use the same answer format.",
            );
        }
        const consolidationPlan =
          task && effectiveConsolidateQuestionIds?.length
            ? resolveConsolidationPlan(
                shouldUpgradeTaskToBoolean
                  ? {
                      ...task,
                      input: "boolean",
                      options_json: JSON.stringify(value.options),
                    }
                  : task,
                effectiveConsolidateQuestionIds,
                degrade,
              )
            : null;
        if (task && shouldUpgradeTaskToBoolean) {
          sql(
            "UPDATE needs_you SET input='boolean',options_json=? WHERE id=?",
          ).run(JSON.stringify(value.options), task.id);
          task = get(task.id)!;
        }
        if (!task) {
          const created = sql(
            `INSERT INTO needs_you
             (kind, answer_key, country, site_origin, prompt, input, multiple, options_json, opened_at, prompt_key, reuse_prompt, blocked_url, page_url)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            value.kind,
            effectiveTaskKey,
            value.scope.country,
            value.scope.siteOrigin,
            value.prompt,
            value.input === "multi_choice" ? "choice" : value.input,
            value.input === "multi_choice" ? 1 : 0,
            JSON.stringify(value.options),
            Date.now(),
            normalizeFormQuestionPrompt(value.prompt),
            value.reusePrompt ? 1 : 0,
            value.kind !== "question" ? (value.blockedUrl ?? null) : null,
            value.kind !== "question" ? (value.pageUrl ?? null) : null,
          );
          task = get(Number(created.lastInsertRowid))!;
        }
        if (consolidationPlan && consolidationPlan.duplicates.length > 0)
          task = applyConsolidationPlan(task, consolidationPlan);
        const shared =
          value.kind === "question" &&
          !!sql(
            "SELECT 1 FROM application_needs_you WHERE task_id=? AND application_id<>? LIMIT 1",
          ).get(task.id, value.applicationId);
        link(
          effectiveExistingQuestionId === value.existingQuestionId &&
            effectiveConsolidateQuestionIds === value.consolidateQuestionIds
            ? value
            : {
                ...value,
                existingQuestionId: effectiveExistingQuestionId,
                consolidateQuestionIds: effectiveConsolidateQuestionIds,
              },
          task.id,
          shared,
        );
        if (value.askReason && !shared) {
          const earlier = toTask(task).askReason?.eligibilityContext;
          const current = value.askReason.eligibilityContext;
          const askReason =
            earlier?.legacyAnswerId &&
            current &&
            !current.legacyAnswerId &&
            earlier.fingerprint === current.fingerprint &&
            earlier.country === current.country &&
            earlier.jobId === current.jobId &&
            earlier.kind === current.kind
              ? {
                  ...value.askReason,
                  eligibilityContext: {
                    ...current,
                    legacyAnswerId: earlier.legacyAnswerId,
                  },
                }
              : value.askReason;
          sql("UPDATE needs_you SET ask_reason_json=? WHERE id=?").run(
            JSON.stringify(askReason),
            task.id,
          );
          task = get(task.id)!;
        }
        if (
          value.answerScope ||
          value.profileTarget ||
          value.factKey ||
          value.sameAsTaskId
        ) {
          // The model's links for this fact; a later ask without them keeps them.
          sql(`UPDATE needs_you SET answer_scope=COALESCE(?,answer_scope),
            question_employer_key=CASE WHEN ? IS NULL THEN question_employer_key ELSE ? END,
            profile_target=COALESCE(?,profile_target), fact_key=COALESCE(?,fact_key),
            same_as_task_id=COALESCE(?,same_as_task_id) WHERE id=?`).run(
            value.answerScope ?? null,
            value.answerScope ?? null,
            value.answerScope === "employer" ? appEmployer.strictKey : null,
            value.profileTarget ?? null,
            value.factKey ?? null,
            value.sameAsTaskId && value.sameAsTaskId !== task.id
              ? value.sameAsTaskId
              : null,
            task.id,
          );
          task = get(task.id)!;
        }
        sql(
          "UPDATE applications SET state = 'needs_you', updated_at = ? WHERE id = ?",
        ).run(Date.now(), value.applicationId);
        changed();
        return { status: "needs_you", task: toTask(task) };
      });
    },

    /** Oldest first: newly arriving cards never insert above the one being answered. */
    list(input: NeedsYouListQuery = {}): NeedsYouPage {
      const { after, limit, kind, group, text, employer } =
        NeedsYouListQuerySchema.parse(input);
      const filter = selectionFilter(store, "tasks", text, kind, employer);
      const where = group
        ? `${filter.where} AND id ${group === "sites" ? "IN" : "NOT IN"} (SELECT task_id FROM source_needs_you)`
        : filter.where;
      const { params } = filter;
      const records = sql(
        `SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url,
           w.company AS waiting_company, w.title AS waiting_title,
           (SELECT count(DISTINCT a.id) FROM application_needs_you n
             JOIN applications a ON a.id = n.application_id
             WHERE n.task_id = t.id AND n.attempt = a.attempt AND a.state IN ('needs_you','failed') AND ${UNARCHIVED_APPLICATION}) AS waiting_count
         FROM (SELECT * FROM needs_you t WHERE ${where} AND id > ? ORDER BY id LIMIT ?) t
         LEFT JOIN jobs w ON w.id = (SELECT a.job_id FROM application_needs_you n
           JOIN applications a ON a.id = n.application_id
           WHERE n.task_id = t.id AND n.attempt = a.attempt AND a.state IN ('needs_you','failed') AND ${UNARCHIVED_APPLICATION}
           ORDER BY a.id LIMIT 1)
         LEFT JOIN source_needs_you n ON n.task_id = t.id
         LEFT JOIN job_sites s ON s.id = n.source_id ORDER BY t.id`,
      ).all(...params, after, limit + 1) as Task[];
      const rows = records.slice(0, limit).map(toTask);
      const countsNow = counts();
      const employerSummaries = summarizeEmployerNeedsYouRows(
        activeEmployerTasks(store),
      );
      const total =
        text || group || employer.trim()
          ? (
              sql(
                `SELECT count(*) AS n FROM (SELECT id FROM needs_you t WHERE ${where} LIMIT ?)`,
              ).get(...params, totalCap + 1) as { n: number }
            ).n
          : kind
            ? countsNow[kind]
            : countsNow.question +
              countsNow.sign_in +
              countsNow.captcha +
              countsNow.mfa +
              countsNow.other;
      return {
        rows,
        nextCursor: records.length > limit ? rows.at(-1)!.id : null,
        total: Math.min(total, totalCap),
        totalCapped: total > totalCap,
        counts: countsNow,
        employerSummaries,
      };
    },

    answer(input: AnswerNeedsYouInput): AnswerNeedsYouResult {
      const value = AnswerNeedsYouInputSchema.parse(input);
      const initialTask = get(value.id);
      if (
        value.answerScope === "employer" ||
        value.applicationIds ||
        (value.remember && value.answerScope === "global") ||
        (initialTask && isEligibilityConflictConfirmKey(initialTask.answer_key))
      ) {
        const task = initialTask;
        if (!task || task.resolved_at !== null)
          return { resolved: false, queued: 0 };
        if (task.kind !== "question")
          throw new Error("Finish this step in the browser.");
        const result = bulk.answerGroup({
          taskIds: [value.id],
          answer: value.answer,
          answerScope: isEligibilityConflictConfirmKey(task.answer_key)
            ? "employer"
            : (value.answerScope ?? "employer"),
          applicationIds: value.applicationIds,
          ...(value.profileTarget &&
          !isEligibilityConflictConfirmKey(task.answer_key)
            ? { profileTarget: value.profileTarget }
            : {}),
        });
        // This path keeps its own saved-answer undo; the workbench entry
        // would never be offered.
        if (result.undoId !== null)
          sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(
            result.undoId,
          );
        return {
          resolved: !result.leftOpen.includes(value.id),
          queued: result.queued,
        };
      }
      return store.transaction(() => {
        const task = get(value.id);
        if (!task || task.resolved_at !== null)
          return { resolved: false, queued: 0 };
        if (task.kind !== "question")
          throw new Error("Finish this step in the browser.");
        const answer = validateAnswer(task, value.answer);
        const { queued } = bulk.answerQuestion(task, answer, value.remember);
        return { resolved: true, queued };
      });
    },

    accessForApplication(applicationId: number): NeedsYouTask[] {
      return (
        sql(`SELECT t.* FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        JOIN applications a ON a.id = n.application_id
        WHERE n.application_id = ? AND n.attempt = a.attempt AND t.kind <> 'question'
          AND t.resolved_at IS NULL`).all(applicationId) as Task[]
      ).map(toTask);
    },

    /** A completed site sign-in can be checked from each waiting posting. */
    applicationsToCheckForAccess(taskId: number): Array<{
      id: number;
      attempt: number;
    }> {
      return sql(`SELECT DISTINCT a.id,a.attempt FROM needs_you requested
        JOIN needs_you t ON (t.id=requested.id OR
          (requested.kind='sign_in' AND t.kind='sign_in' AND t.site_origin=requested.site_origin))
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
        WHERE requested.id=? AND requested.kind<>'question' AND ${UNARCHIVED_APPLICATION}
          AND requested.resolved_at IS NULL AND requested.blocked_url IS NULL
          AND t.resolved_at IS NULL AND t.blocked_url IS NULL AND a.state='needs_you'`).all(
        taskId,
      ) as Array<{ id: number; attempt: number }>;
    },

    blockedSite(origin: string): NeedsYouTask | null {
      const row = sql(
        `SELECT * FROM needs_you t WHERE site_origin=? AND blocked_url IS NOT NULL AND resolved_at IS NULL AND ${VISIBLE_NEEDS_YOU_TASK} ORDER BY id LIMIT 1`,
      ).get(origin) as Task | undefined;
      return row ? toTask(row) : null;
    },

    /** Complete the handoff only after its own application page was checked. */
    completeAccess(id: number, verifiedApplicationId: number): boolean {
      return store.transaction(() => {
        const task = get(id);
        if (
          !task ||
          task.kind === "question" ||
          task.blocked_url ||
          task.resolved_at !== null
        )
          return false;
        const linked =
          sql(`SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id
          WHERE n.task_id=? AND n.application_id=? AND n.attempt=a.attempt AND ${UNARCHIVED_APPLICATION} AND a.state IN ('needs_you','running','failed')`).get(
            id,
            verifiedApplicationId,
          );
        if (!linked) return false;
        sql(
          "DELETE FROM application_needs_you WHERE task_id=? AND application_id=?",
        ).run(id, verifiedApplicationId);
        sql(`UPDATE applications SET state='queued',queued_at=?,updated_at=? WHERE id=? AND state IN ('needs_you','failed')
          AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          WHERE n.application_id=applications.id AND n.attempt=applications.attempt AND t.resolved_at IS NULL)`).run(
          Date.now(),
          Date.now(),
          verifiedApplicationId,
        );
        sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id
          WHERE n.task_id=? AND n.attempt=a.attempt AND a.state IN ('queued','running','needs_you','failed'))`).run(
          Date.now(),
          id,
          id,
        );
        changed();
        return true;
      });
    },

    /** Whether this application's current attempt still waits on this field. */
    waitsOn(applicationId: number, fieldKey: string): boolean {
      return !!sql(`SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
        JOIN applications a ON a.id=n.application_id
        WHERE n.application_id=? AND n.field_key=? AND n.attempt=a.attempt AND t.resolved_at IS NULL`).get(
        applicationId,
        fieldKey,
      );
    },

    /**
     * The person's answer to this application's field, with the attempt it
     * was asked in and the words it asked with, once they gave one.
     */
    fieldAnswer(
      applicationId: number,
      fieldKey: string,
    ): { answer: string; attempt: number; prompt: string } | null {
      const row = sql(`SELECT t.answer, n.attempt,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id
        WHERE n.application_id=? AND n.field_key=? AND t.resolved_at IS NOT NULL`).get(
        applicationId,
        fieldKey,
      ) as
        | { answer: string | null; prompt: string; attempt: number }
        | undefined;
      return row?.answer
        ? { answer: row.answer, attempt: row.attempt, prompt: row.prompt }
        : null;
    },

    /** Answered links survive retries even when the latest page no longer
     * shows the field. A consolidated link keeps its own original wording. */
    answeredFields(applicationId: number) {
      const rows =
        sql(`SELECT n.field_key, ${EFFECTIVE_ANSWER} AS answer, t.answer AS given,
          t.answer_scope, t.resolved_at, COALESCE(w.withdrawn_at, e.updated_at) AS edited_at,
          CASE WHEN w.task_id IS NOT NULL THEN 'withdrawn'
            WHEN t.answer_scope = 'employer' THEN ${EFFECTIVE_EMPLOYER_SCOPE} END AS kept,
          COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
          COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
          COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json,
          json_extract(COALESCE(json_extract(n.question_context_json, '$.askReasonJson'),
            t.ask_reason_json), '$.eligibilityContext.kind') AS eligibility_kind,
          COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        ${EMPLOYER_ANSWER_EDIT_JOIN}
        LEFT JOIN forgotten_form_answer_sources w ON w.task_id=t.id
        WHERE n.application_id = ? AND t.kind = 'question' AND t.input <> 'file'
          AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
        ORDER BY t.id`).all(applicationId) as Array<{
          field_key: string;
          prompt: string;
          answer: string;
          given: string;
          answer_scope: string | null;
          kept: "employer" | "role" | "withdrawn" | null;
          eligibility_kind: "work_authorization" | "visa_sponsorship" | null;
          site_origin: string;
          country: string;
          options_json: string;
          resolved_at: number;
          edited_at: number | null;
        }>;
      // The person's later correction is the answer; a withdrawn one is
      // history the form must not reuse, kept so the model knows why.
      return rows.map((row) => ({
        fieldKey: row.field_key,
        prompt: row.prompt,
        answer: row.answer,
        scoped: row.answer_scope === "employer",
        eligibilityKind: row.eligibility_kind,
        siteOrigin: row.site_origin,
        country: row.country,
        options: JSON.parse(row.options_json) as string[],
        savedAt: row.resolved_at,
        ...(row.edited_at !== null && row.answer !== row.given
          ? { correctedAt: row.edited_at }
          : {}),
        ...(row.kept === "withdrawn" && row.edited_at !== null
          ? { withdrawnAt: row.edited_at }
          : {}),
      }));
    },

    /** Dated answers on other roles at this employer. Keep their original
     * context separate from the current form and from reusable answers.
     * Reading history never resolves a question or grants a new permission. */
    earlierEmployerAnswers(applicationId: number, siteOrigin: string) {
      const current = employerIdentityForApplication(applicationId);
      if (!current.strictKey && !current.urls.length) return [];
      // The model's employer question, unless the person narrowed or
      // withdrew it, and any answer the person widened to the employer
      // (its company is compared below like every other row).
      const rows = sql(
        `SELECT DISTINCT t.id AS task_id, j.company, j.title, j.url, j.apply_url,
           a.submission_outcome_json, d.execution_json, d.review_json,
           t.resolved_at, ${EFFECTIVE_ANSWER} AS answer, t.answer AS given,
           e.updated_at AS edited_at, n.field_key, t.answer_key,
           COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
           COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
           COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
           COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json
         FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
         JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
         LEFT JOIN application_details d ON d.application_id = a.id
         ${EMPLOYER_ANSWER_EDIT_JOIN}
         WHERE ${EFFECTIVE_EMPLOYER_SCOPE} = 'employer'
           AND n.application_id <> ?
           AND t.kind = 'question' AND t.input <> 'file'
           AND t.answer_scope = 'employer' AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
         ORDER BY t.resolved_at, n.application_id`,
      ).all(applicationId) as Array<{
        task_id: number;
        company: string;
        title: string;
        url: string;
        apply_url: string | null;
        submission_outcome_json: string | null;
        execution_json: string | null;
        review_json: string | null;
        resolved_at: number;
        answer: string;
        given: string;
        edited_at: number | null;
        field_key: string;
        answer_key: string;
        prompt: string;
        site_origin: string;
        country: string;
        options_json: string;
      }>;
      const keys = new Set(current.strictKey ? [current.strictKey] : []);
      return rows.flatMap((row) => {
        const key = strictEmployerKey(row.company);
        const rowUrls = [
          row.apply_url,
          row.url,
          ...extractObservedApplicationTargetUrls({
            executionJson: row.execution_json,
            reviewJson: row.review_json,
            outcomeJson: row.submission_outcome_json,
          }),
        ];
        // The exact form both reached is evidence of the same posting only
        // for one employer: a shared intake never carries Employer A's
        // answer to Employer B.
        const samePostingUrl = samePostingForEmployers(
          { urls: rowUrls, strictKeys: [key] },
          {
            urls: [...current.urls, ...current.observedUrls],
            strictKeys: [current.strictKey],
          },
        );
        if (
          (!samePostingUrl && (!key || !keys.has(key))) ||
          isEligibilityConflictConfirmKey(row.field_key) ||
          isEligibilityConflictConfirmKey(row.answer_key) ||
          !employerIdentitiesCompatible({
            samePostingUrl,
            appStrictKey: key,
            appUrls: [row.apply_url, row.url],
            appSiteOrigin: row.site_origin,
            targetStrictKeys: keys,
            targetUrls: current.urls,
            targetSiteOrigin: siteOrigin,
            requireSameEmployer: true,
          })
        )
          return [];
        return [{
          priorRole: { company: row.company, title: row.title },
          // Named as the source when Apply uses it, so the person's list of
          // these answers can show each later role it reached.
          storedFactId: employerAnswerSourceId(row.task_id),
          prompt: row.prompt,
          answer: row.answer,
          options: JSON.parse(row.options_json) as string[],
          country: row.country,
          siteOrigin: row.site_origin,
          savedAt: row.resolved_at,
          ...(row.edited_at !== null && row.answer !== row.given
            ? { correctedAt: row.edited_at }
            : {}),
        }];
      });
    },

    /** Answers the person gave for one other role at this employer, with
     * that original scope. History for the model, never a reusable answer. */
    priorOneRoleAnswers(applicationId: number, siteOrigin: string) {
      return priorDecisions.forApplication(applicationId, siteOrigin);
    },

    /** The words of the open item this application waits on for a field. */
    openPrompt(applicationId: number, fieldKey: string): string | null {
      const row = sql(`SELECT
        COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt
        FROM application_needs_you n
        JOIN needs_you t ON t.id=n.task_id
        WHERE n.application_id=? AND n.field_key=? AND t.resolved_at IS NULL`).get(
        applicationId,
        fieldKey,
      ) as { prompt: string } | undefined;
      return row?.prompt ?? null;
    },

    /**
     * The site settled this field itself, such as an upload it now accepts:
     * the application stops waiting on it, and the task closes once nothing
     * else waits on it. A waiting application with nothing left is refilled.
     * Only the application's current attempt may settle it, an item asked
     * in that attempt or before, and only while the task is still open; an
     * answered task keeps the person's answer.
     */
    dropQuestion(
      applicationId: number,
      attempt: number,
      fieldKey: string,
    ): boolean {
      return store.transaction(() => {
        const link = sql(`SELECT n.task_id FROM application_needs_you n
          JOIN needs_you t ON t.id=n.task_id JOIN applications a ON a.id=n.application_id
          WHERE n.application_id=? AND n.field_key=? AND a.attempt=? AND n.attempt<=? AND ${UNARCHIVED_APPLICATION}
            AND t.resolved_at IS NULL`).get(
          applicationId,
          fieldKey,
          attempt,
          attempt,
        ) as { task_id: number } | undefined;
        if (!link) return false;
        sql(
          "DELETE FROM application_needs_you WHERE application_id=? AND field_key=?",
        ).run(applicationId, fieldKey);
        const closed =
          sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM application_needs_you WHERE task_id=?)`).run(
            Date.now(),
            link.task_id,
            link.task_id,
          );
        if (closed.changes)
          sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(
            link.task_id,
          );
        sql(`UPDATE applications SET state='queued',queued_at=?,updated_at=? WHERE id=? AND state IN ('needs_you','failed')
          AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
          WHERE n.application_id=applications.id AND n.attempt=applications.attempt AND t.resolved_at IS NULL)`).run(
          Date.now(),
          Date.now(),
          applicationId,
        );
        changed();
        return true;
      });
    },

    /** An application waits on a field's item again (`createWaitAgain`). */
    waitAgain,

    forgetAnswer(
      key: string,
      inputScope: Partial<FormAnswerScope> = {},
    ): boolean {
      const scope = FormAnswerScopeSchema.parse(inputScope);
      return store.transaction(() => {
        const result = sql(
          "DELETE FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ?",
        ).run(key, scope.country, scope.siteOrigin);
        if (result.changes) {
          savedAnswersChanged();
          changed();
        }
        return !!result.changes;
      });
    },
  };
  return {
    ...api,
    triage: bulk.triage,
    answerProgress: bulk.answerProgress,
    dismissAnswerProgress: bulk.dismissAnswerProgress,
    waitingQuestions: bulk.waitingQuestions,
    answerReviewedQuestions: bulk.answerReviewedQuestions,
    previewAnswerReuse: bulk.previewAnswerReuse,
    answerGroup: bulk.answerGroup,
    skip: bulk.skip,
    park: bulk.park,
    decline: bulk.decline,
    recheckItems: bulk.recheckItems,
    archiveClosed: bulk.archiveClosed,
    promoteAnswers: bulk.promoteAnswers,
    employerAnswers: bulk.employerAnswers,
    changeEmployerAnswer: bulk.changeEmployerAnswer,
    undoEmployerAnswerChange: bulk.undoEmployerAnswerChange,
    undoBulk: bulk.undo,
  };
}
