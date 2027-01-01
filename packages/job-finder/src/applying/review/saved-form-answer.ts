// Kept apart from application-form-questions: the app loads this at startup, without the browser agent.
import { createHash } from "node:crypto";
import {
  normalizeFormQuestionPrompt,
  type RememberFormAnswerInput,
} from "@nestor/contracts";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);

export function describeSavedFormAnswer(
  prompt: string,
  answer: string,
): Pick<RememberFormAnswerInput, "key" | "input" | "options" | "answer"> {
  const input = /^(?:yes|no)$/iu.test(answer)
    ? "boolean"
    : /^[-+]?\d+(?:\.\d+)?$/u.test(answer)
      ? "number"
      : "text";
  return {
    key: `question:${digest(`${normalizeFormQuestionPrompt(prompt)}|${input}|`)}`,
    input,
    options: [],
    answer:
      input === "boolean"
        ? answer.toLowerCase() === "yes"
          ? "Yes"
          : "No"
        : answer,
  };
}
