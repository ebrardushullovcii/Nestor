import type { LiveTurn } from "@nestor/contracts";
import { askedPart, heardAgain } from "../answering/asked-words";
import { hasQuestion } from "../answering/same-question";

const wordsOf = (text: string) => text.trim().split(/\s+/);

/** What is behind the question in this text, also when its last words were heard better since. */
function behind(question: string, text: string) {
  const at = text.indexOf(question);
  if (at >= 0) return text.slice(at + question.length).trim();
  if (!heardAgain(text, question)) return "";
  const words = wordsOf(text);
  return words.slice(askedPart(wordsOf(question), words)).join(" ");
}

/**
 * What they added to a question that has its answer already. That one stands
 * above it, so only these words are news.
 */
export function addedWords(
  { text, update }: { text: string; update?: boolean | undefined },
  before: readonly Pick<LiveTurn, "question" | "answer">[],
) {
  if (!update) return undefined;
  const answered = before.filter(({ question, answer }) => question && answer);
  // The person may have typed one of their own in between.
  const last =
    answered.findLast(({ question }) => hasQuestion(text, question)) ??
    answered.at(-1);
  return (last && behind(last.question, text)) || undefined;
}
