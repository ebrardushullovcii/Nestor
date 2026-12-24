/** How words sound, whatever way they are written. */

const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Partial<Record<string, number>> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
};
const said: Partial<Record<string, string>> = {
  gonna: "goingto",
  wanna: "wantto",
  gotta: "gotto",
};

/** What is written around words and not said: quotes, brackets, and what ends a part of a sentence. */
const AROUND = String.raw`["'\p{Pi}\p{Pf}\p{Ps}\p{Pe}\p{Pd},;:!?¿¡…]`;
const before = new RegExp(`^(?:${AROUND}|\\.{2,})+`, "u");
const behind = new RegExp(`(?:${AROUND}|\\.)+$`, "u");

/**
 * Its letters, and every sign that is part of it: "C++" is not "C", and
 * ".NET" is not "net". The recognizer sets the marks around it as it likes.
 */
export function lettersOf(word: string) {
  const letters = word
    .toLowerCase()
    .replace(before, "")
    .replace(behind, "")
    .replace(/['’]/g, "");
  return said[letters] ?? letters;
}

function valueOf(word: string) {
  if (/^\d+$/.test(word)) return Number(word);
  const ten = TENS.indexOf(word);
  if (ten >= 0) return ten * 10 + 20;
  const small = SMALL.indexOf(word);
  return small < 0 ? undefined : small;
}
const isScale = (word: string) => word === "hundred" || word in SCALES;
const counts = (word: string) => valueOf(word) !== undefined || isScale(word);

/** It is a number, or part of one. */
export const isNumber = (word: string) => /\d/.test(word) || counts(word);

export interface Spoken {
  readonly word: string;
  /** A sentence ends with it. */
  readonly ends: boolean;
}

/** One number as it is said: "two hundred and five", or "twenty" and then "five". */
function counting() {
  let total = 0;
  let part = 0;
  /** Up to which number the next one still belongs to it. */
  let room = 0;
  function scale(word: string) {
    // "A hundred".
    part ||= 1;
    room = word === "hundred" ? 100 : 1000;
    if (word === "hundred") return void (part *= 100);
    total += part * (SCALES[word] ?? 1);
    part = 0;
  }
  return {
    takes: (word: string) => isScale(word) || (valueOf(word) ?? room) < room,
    add(word: string) {
      const value = valueOf(word);
      if (value === undefined) return scale(word);
      part += value;
      room = value >= 20 && value < 100 && value % 10 === 0 ? 10 : 0;
    },
    value: () => String(total + part),
  };
}

const written = (text: string) =>
  text
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(/(\d)\.(?=\d)/g, "$1 point ")
    .replace(/%/g, " percent")
    .replace(/(^|\s)-(?=\d)/g, "$1minus ")
    .trim()
    .split(/[\s-]+/)
    .map((word) => ({
      word: lettersOf(word),
      ends: /[.?!]["”’)]*$/.test(word),
    }))
    .filter(({ word }) => word);

/** Its words, with every number by its value: "twenty five" is 25, and not 20. */
export function spokenWords(text: string): Spoken[] {
  const out: Spoken[] = [];
  let number: ReturnType<typeof counting> | undefined;
  const all = written(text);
  const silent = (word: string, next = "") =>
    (word === "a" && isScale(next)) ||
    (word === "and" && !isScale(next) && !!number?.takes(next));
  for (const [n, { word, ends }] of all.entries()) {
    if (silent(word, all[n + 1]?.word)) continue;
    if (!counts(word)) {
      number = undefined;
      out.push({ word, ends });
      continue;
    }
    if (number?.takes(word) && !out.at(-1)?.ends) out.pop();
    else number = counting();
    number.add(word);
    out.push({ word: number.value(), ends });
  }
  return out;
}
