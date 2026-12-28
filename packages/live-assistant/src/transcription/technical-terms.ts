import type { LiveTurn } from "@nestor/contracts";
import { core, correctedTerm, technicalTerms } from "./speech-catalog";

/** Consider the stream only when its full wording agrees around a term.
 * A valid term in the final read wins over a competing early guess. */
export function alternateReading(text: string, streamed: string) {
  const term = correctedTerm(text, streamed);
  if (!term) return;
  const other = technicalTerms(streamed);
  if (technicalTerms(text).some((name) => !other.includes(name))) return;
  return term;
}

/** Give recent mentions priority. Forget them on a new call. */
export function speechVocabulary() {
  let recent: string[][] = [];
  let selected: string[] = [];
  let current = core;
  let learned: string[] = [];
  const readings = new Map<string, { text: string; term: string }>();
  function update() {
    const next = [
      ...new Set([...core, ...learned, ...recent.flat(), ...selected]),
    ].slice(0, 32);
    if (next.length !== current.length || next.some((v, i) => v !== current[i]))
      current = next;
  }
  return {
    current: () => current,
    restore(saved: string[]) {
      learned = technicalTerms(...saved)
        .filter((term) => !core.includes(term))
        .slice(0, 6);
      update();
    },
    learn({ heard, question, sentAs }: LiveTurn) {
      if (sentAs !== "edited" || !heard) return;
      const term = correctedTerm(heard, question);
      if (!term || core.includes(term)) return;
      learned = [term, ...learned.filter((other) => other !== term)].slice(
        0,
        6,
      );
      update();
      return term;
    },
    // Only their current, unedited question may use the second hearing.
    record(id: string, text: string, term: string | undefined) {
      readings.delete(id);
      if (!term) return;
      readings.set(id, { text, term });
      if (readings.size > 12) readings.delete(readings.keys().next().value!);
    },
    alternative({ utteranceId, heard, sentAs }: LiveTurn) {
      const match = utteranceId && readings.get(utteranceId);
      return match && sentAs !== "edited" && heard?.endsWith(match.text)
        ? match.term
        : undefined;
    },
    select(texts: string[]) {
      selected = technicalTerms(...texts);
      update();
    },
    hear(text: string) {
      recent = [technicalTerms(text), ...recent.slice(0, 3)];
      update();
    },
    clear() {
      recent = [];
      selected = [];
      learned = [];
      readings.clear();
      current = core;
    },
  };
}

/** A joint read can disambiguate one technical term in the original
 * question. Keep the correction itself and every surrounding word intact. */
export function reviseTerm(
  {
    before,
    correction,
    joined,
  }: { before: string; correction: string; joined: string },
  vocabulary: readonly string[],
) {
  if (!joined.endsWith(correction)) return;
  const revised = joined.slice(0, -correction.length).trim();
  if (revised === before) return;
  const from = before.split(/\s+/u);
  const to = revised.split(/\s+/u);
  if (from.length !== to.length) return;
  const lower = revised.toLowerCase();
  for (const term of vocabulary) {
    const at = lower.indexOf(term.toLowerCase());
    if (
      at < 0 ||
      (at && revised[at - 1] !== " ") ||
      /[\p{L}\p{N}]/u.test(revised[at + term.length] ?? "")
    )
      continue;
    const start = revised.slice(0, at).split(" ").length - 1;
    const end = start + term.split(" ").length;
    const original = from
      .slice(start, end)
      .join(" ")
      .replace(/[.?!,]+$/u, "")
      .toLowerCase();
    if (vocabulary.some((name) => name.toLowerCase() === original)) continue;
    if (from.every((word, i) => word === to[i] || (i >= start && i < end)))
      return revised;
  }
}
