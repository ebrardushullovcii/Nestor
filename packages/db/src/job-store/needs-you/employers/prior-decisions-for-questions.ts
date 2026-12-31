import type { NeedsYouPriorDecision } from "@nestor/contracts";

import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import {
  createEmployerKeyCache,
  readOneRoleAnswers,
  readOptions,
  type OneRoleRow,
} from "./one-role-answers";

/** The open question a card shows, with the employers and choices of its forms. */
export type PriorDecisionTarget = {
  id: number;
  answer_key: string;
  prompt_key: string;
  fact_key?: string | null;
  input: string;
  multiple?: number;
  options_json: string;
  /** The waiting forms: their employer and the choices each recorded. */
  fields: ReadonlyArray<{ company: string; options_json?: string | null }>;
};

// An identical list this long is the employer's own wording for one
// question. A short list (Yes/No) is shared by unrelated questions.
const EMPLOYER_CHOICES_MIN = 3;

type IndexedAnswer = {
  index: number;
  row: OneRoleRow;
  parsedOptions: string[];
};

interface Match {
  item: IndexedAnswer;
  match: NeedsYouPriorDecision["match"];
}

const matchRank: Record<NeedsYouPriorDecision["match"], number> = {
  same_question: 3,
  same_fact: 2,
  same_employer_choices: 1,
};

/** The answers by each thing a question can share with them. */
function indexAnswers(answers: readonly OneRoleRow[]) {
  const optionsCache = new Map<
    string,
    { parsed: string[]; canonical: string | null }
  >();
  const parseOptions = (raw: string) => {
    const cached = optionsCache.get(raw);
    if (cached) return cached;
    const parsed = readOptions(raw);
    const entry = {
      parsed,
      canonical:
        parsed.length >= EMPLOYER_CHOICES_MIN ? JSON.stringify(parsed) : null,
    };
    optionsCache.set(raw, entry);
    return entry;
  };

  const getStrictKey = createEmployerKeyCache();
  const byAnswerKey = new Map<string, IndexedAnswer[]>();
  const byPromptKey = new Map<string, IndexedAnswer[]>();
  const byFactKey = new Map<string, IndexedAnswer[]>();
  const byEmployerChoices = new Map<string, IndexedAnswer[]>();
  const pushTo = (
    map: Map<string, IndexedAnswer[]>,
    key: string,
    item: IndexedAnswer,
  ) => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };

  for (let index = 0; index < answers.length; index += 1) {
    const row = answers[index]!;
    const { parsed: parsedOptions, canonical } = parseOptions(row.options_json);
    const item: IndexedAnswer = { index, row, parsedOptions };
    pushTo(byAnswerKey, row.answer_key, item);
    if (row.prompt_key) pushTo(byPromptKey, row.prompt_key, item);
    if (row.fact_key) pushTo(byFactKey, row.fact_key, item);
    if (canonical !== null) {
      const employerKey = getStrictKey(row.company);
      if (employerKey) {
        pushTo(
          byEmployerChoices,
          `${row.input}\0${row.multiple}\0${employerKey}\0${canonical}`,
          item,
        );
      }
    }
  }

  return {
    byAnswerKey,
    byPromptKey,
    byFactKey,
    byEmployerChoices,
    parseOptions,
    getStrictKey,
  };
}

function matchesFor(
  target: PriorDecisionTarget,
  {
    byAnswerKey,
    byPromptKey,
    byFactKey,
    byEmployerChoices,
    parseOptions,
    getStrictKey,
  }: ReturnType<typeof indexAnswers>,
): Match[] {
  const matched = new Map<
    number,
    { item: IndexedAnswer; match: NeedsYouPriorDecision["match"] }
  >();
  const recordMatches = (
    items: readonly IndexedAnswer[] | undefined,
    match: NeedsYouPriorDecision["match"],
  ) => {
    if (!items) return;
    const rank = matchRank[match];
    for (const item of items) {
      const existing = matched.get(item.index);
      if (!existing || rank > matchRank[existing.match]) {
        matched.set(item.index, { item, match });
      }
    }
  };

  recordMatches(byAnswerKey.get(target.answer_key), "same_question");
  if (target.prompt_key) {
    recordMatches(byPromptKey.get(target.prompt_key), "same_question");
  }
  if (target.fact_key) {
    recordMatches(byFactKey.get(target.fact_key), "same_fact");
  }

  const employers = new Set<string>();
  for (const field of target.fields) {
    const key = getStrictKey(field.company);
    if (key) employers.add(key);
  }
  if (employers.size > 0) {
    const canonicalChoices = new Set<string>();
    const addChoice = (raw: string | null | undefined) => {
      if (!raw) return;
      const { canonical } = parseOptions(raw);
      if (canonical !== null) canonicalChoices.add(canonical);
    };
    addChoice(target.options_json);
    for (const field of target.fields) addChoice(field.options_json);
    const multiple = target.multiple ?? 0;
    for (const employerKey of employers) {
      for (const canonical of canonicalChoices) {
        recordMatches(
          byEmployerChoices.get(
            `${target.input}\0${multiple}\0${employerKey}\0${canonical}`,
          ),
          "same_employer_choices",
        );
      }
    }
  }

  return [...matched.values()].sort(
    (left, right) => left.item.index - right.item.index,
  );
}

/** One decision for each earlier answer, with every role it was given on. */
function decisionsFrom(matches: readonly Match[]): NeedsYouPriorDecision[] {
  const byTask = new Map<number, NeedsYouPriorDecision>();
  for (const { item, match } of matches) {
    const answer = item.row;
    const role = {
      applicationId: answer.application_id,
      company: answer.company,
      title: answer.title,
    };
    const existing = byTask.get(answer.task_id);
    if (existing) {
      if (!existing.roles.some((r) => r.applicationId === role.applicationId))
        existing.roles.push(role);
      continue;
    }
    byTask.set(answer.task_id, {
      taskId: answer.task_id,
      scope: "one_role_only",
      match,
      roles: [role],
      prompt: answer.prompt,
      answer: answer.answer,
      options: [...item.parsedOptions],
      resolvedAt: toIso(answer.resolved_at),
    });
  }
  return [...byTask.values()];
}

/**
 * For Needs you: each open question's earlier one-role answers to the
 * same question or fact, or to the same employer's identical choices.
 */
export function priorDecisionsForQuestions(
  sql: JobStore["sql"],
  targets: readonly PriorDecisionTarget[],
): Map<number, NeedsYouPriorDecision[]> {
  const result = new Map<number, NeedsYouPriorDecision[]>();
  const questions = targets.filter((target) => target.input !== "file");
  if (!questions.length) return result;
  const answers = readOneRoleAnswers(sql, false);
  if (!answers.length) return result;
  const index = indexAnswers(answers);
  for (const target of questions) {
    const matches = matchesFor(target, index);
    if (matches.length) result.set(target.id, decisionsFrom(matches));
  }
  return result;
}
