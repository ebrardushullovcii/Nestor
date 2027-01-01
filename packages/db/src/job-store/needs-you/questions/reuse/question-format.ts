import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
  formQuestionText,
  preserveTechnologyTokens,
  parseMultiChoiceAnswer,
  type RequestNeedsYouInput,
} from "@nestor/contracts";
import { createHash } from "node:crypto";
import { type Task, inputOf } from "../../cards/task";

const SELECT_PLACEHOLDER_SUFFIX = /\s+(?:[—–-])\s+select(?:\.{3}|…)?\s*$/iu;

/** Strips trailing combobox placeholder suffixes like " — Select..." from question prompts. */
export function stripSelectPlaceholderSuffix(prompt: string): string {
  const stripped = prompt.replace(SELECT_PLACEHOLDER_SUFFIX, "").trim();
  return stripped || prompt;
}

/** Conflicting answers to one meaning are a person decision, never a latest-row guess. */
export function uniquePromptAnswer<
  T extends { prompt: string; answer: string },
>(rows: readonly T[], prompt: string): T | null {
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

/** What a list shows of an answer: a multi_choice selection as its options. */
export function answerPreview(input: string, answer: string): string {
  if (input === "multi_choice")
    try {
      const chosen = JSON.parse(answer) as unknown;
      if (Array.isArray(chosen)) return chosen.join(", ").slice(0, 140);
    } catch {
      /* Shown as stored. */
    }
  return answer.slice(0, 140);
}

export function formatDigest(
  value: Pick<RequestNeedsYouInput, "input" | "options">,
): string {
  return createHash("sha256")
    .update(JSON.stringify([value.input, [...new Set(value.options)].sort()]))
    .digest("hex")
    .slice(0, 12);
}

export function sameFormat(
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

export function compatibleYesNoFormat(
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

/** One reusable Yes/No question may be rendered as plain text or native choices. */
export function compatibleYesNoQuestion(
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
