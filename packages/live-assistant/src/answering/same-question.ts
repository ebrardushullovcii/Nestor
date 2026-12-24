import { spokenWords, type Spoken } from "./spoken-words";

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
