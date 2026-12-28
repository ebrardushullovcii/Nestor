import type { LiveTurn } from "@nestor/contracts";
import type { Question } from "./speech";
import { isNumber, lettersOf, type Spoken, spokenWords } from "./spoken-words";

/**
 * Whether it is the same question, by its words. Only for where nothing else
 * can tell: one that has a topic, a press, an answer or a card is followed by
 * that. Two that differ by a word or a number are two.
 */

const joined = (words: readonly Spoken[]) =>
  words.map(({ word }) => word).join("");

/** The same words, however they are written: "twenty five" is "25". */
export const sameWords = (one: string, other: string) =>
  joined(spokenWords(one)) === joined(spokenWords(other));

/**
 * It is that question, or that question and more: it stands in there as said,
 * from the start of a sentence. A finished one ends there too, so "Why?" is
 * not in "Why did you leave?".
 */
export function hasQuestion(text: string, question: string) {
  const [all, part] = [spokenWords(text), spokenWords(question)];
  const wanted = joined(part);
  const finished = part.at(-1)?.ends;
  return all.some((_, from) => {
    if (from && !all[from - 1]?.ends) return false;
    let have = "";
    let at = from;
    while (have.length < wanted.length && at < all.length)
      have += all[at++]?.word ?? "";
    return have === wanted && (!finished || !!all[at - 1]?.ends);
  });
}

/** Re-reading a term can change the words of an unseen draft. It is still
 * the same question, so releasing its original answer would publish twice. */
export const includesQuestion = (next: Question, prior: Question) =>
  (next.revises !== undefined && next.revises === prior.utteranceId) ||
  hasQuestion(next.text, prior.text);

/** Every number counts alike here: one that was heard wrong still has its place. */
const NUMBER = "0";
const lettersOfAll = (words: readonly string[]) =>
  words
    .map(lettersOf)
    .map((word) => (isNumber(word) ? NUMBER : word))
    .map((word, n, all) =>
      word === NUMBER && all[n - 1] === NUMBER ? "" : word,
    );

/** The fewest changes that turn all of `from` into the first n letters of `to`. */
function changes(from: string, to: string) {
  let costs = Array.from({ length: to.length + 1 }, (_, n) => n);
  [...from].forEach((letter, row) => {
    const next = [row + 1];
    for (let n = 0; n < to.length; n++) {
      const swap = (costs[n] ?? 0) + (letter === to[n] ? 0 : 1);
      next.push(Math.min(swap, (costs[n + 1] ?? 0) + 1, (next[n] ?? 0) + 1));
    }
    costs = next;
  });
  return costs;
}

/**
 * It begins with another hearing of that question. A loose match, so only for
 * the words of one phrase, or for a question known to go on with that one.
 */
export function heardAgain(text: string, question: string) {
  const [from, to] = [question, text].map((words) =>
    lettersOfAll(words.trim().split(/\s+/)).join(""),
  ) as [string, string];
  return Math.min(...changes(from, to)) <= from.length / 4;
}

/**
 * How many of `words` say what `asked` said. The final words can differ from the
 * ones that were on screen when it was asked, so this is the closest match.
 */
export function askedPart(asked: readonly string[], words: readonly string[]) {
  const [from, to] = [lettersOfAll(asked), lettersOfAll(words)];
  const first = from.findIndex((word, n) => word !== to[n]);
  const same = first < 0 ? from.length : first;
  const left = from.slice(same).join("");
  const costs = changes(left, to.slice(same).join(""));
  /** Where each word ends. */
  let end = 0;
  const ends = [0, ...to.slice(same).map((word) => (end += word.length))];
  const rank = (n: number): [number, number, number] => [
    costs[n] ?? 0,
    ends.includes(n) ? 0 : 1,
    Math.abs(n - left.length),
  ];
  const better = (a: number, b: number) => {
    const [one, other] = [rank(a), rank(b)];
    const at = one.findIndex((value, n) => value !== other[n]);
    return at >= 0 && (one[at] ?? 0) < (other[at] ?? 0);
  };
  const best = costs.reduce((least, _, n) => (better(n, least) ? n : least), 0);
  // Half a word was asked as the whole one, and so was half of "twenty five".
  const last = ends.find((place) => place >= best);
  return same + ends.findLastIndex((place) => place === last);
}

/**
 * What goes with the words that were shown: the rest of their sentence too, but
 * not what began behind that.
 */
export function withShown(shown: string, text: string) {
  const words = text.trim().split(/\s+/);
  const part = askedPart(shown.trim().split(/\s+/), words);
  const end = words.findIndex((w, n) => n >= part - 1 && /[.?!]$/.test(w));
  return end < 0 ? text : words.slice(0, end + 1).join(" ");
}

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
