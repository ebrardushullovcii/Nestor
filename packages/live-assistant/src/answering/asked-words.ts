const spelled =
  /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion)$/;
const NUMBER = "#";
const spoken: Partial<Record<string, string>> = {
  gonna: "goingto",
  wanna: "wantto",
  gotta: "gotto",
};

/** Only the letters count, and "twenty five" is the same number as "25". */
function lettersOf(word: string) {
  const letters = word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return /\d/.test(letters) || spelled.test(letters)
    ? NUMBER
    : (spoken[letters] ?? letters);
}
const lettersOfAll = (words: readonly string[]) =>
  words
    .map(lettersOf)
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

/** It has that question in it, or begins with it in the final words. */
export function holds(text: string, question: string) {
  if (text.includes(question) || says(text, question)) return true;
  const [from, to] = [question, text].map((words) =>
    lettersOfAll(words.trim().split(/\s+/)).join(""),
  ) as [string, string];
  return Math.min(...changes(from, to)) <= from.length / 4;
}

/** It has exactly that question in it, however its numbers are written by now. */
export function says(text: string, question: string) {
  const [all, part] = [text, question].map((words) =>
    lettersOfAll(words.trim().split(/\s+/)).join(""),
  ) as [string, string];
  return all.includes(part);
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
