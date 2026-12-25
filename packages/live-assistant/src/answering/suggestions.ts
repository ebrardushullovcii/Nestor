import type { LiveSuggestion, LiveSuggestionPicture } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { OwnSpeech } from "../transcription/own-speech";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";

export type Suggestions = ReturnType<typeof createSuggestions>;

/** Older questions step aside; the newest stays on top. */
export const MAX_WAITING_QUESTIONS = 3;
/** Kept as quiet lines in the conversation, with their pictures. */
const MAX_PASSED = 30;
/** Two questions this close together both still wait for an answer. */
const NEWER_MS = 20_000;
export const OLD_MS = 120_000;
/** The captions were behind: the talk has moved on, but it may still be open. */
const LATE_MS = 10_000;
/** So far behind that it is only kept to be found. */
const TOO_LATE_MS = 30_000;
/** Said by the person since the question: they answered it themselves. */
export const ANSWERED_WORDS = 20;

export const isLate = (
  services: Pick<LiveServices, "clock">,
  { heardAt }: Pick<Utterance, "heardAt">,
  than = LATE_MS,
) => services.clock() - Date.parse(heardAt) > than;
/** Calls `then` once this was heard longer ago `than` that: `isLate` says yes by then. */
export const onceOlder = (
  { clock }: Pick<LiveServices, "clock">,
  { heardAt, than }: Pick<Utterance, "heardAt"> & { than: number },
  then: () => void,
) => {
  const age = clock() - Date.parse(heardAt);
  setTimeout(then, Math.max(0, than - age) + 2);
};

const lateness = (services: LiveServices, utterance: Utterance) => ({
  ...(isLate(services, utterance) ? { late: true } : {}),
  ...(isLate(services, utterance, TOO_LATE_MS) ? { passed: true } : {}),
});
/** Without the one it had. */
function withPicture(entry: LiveSuggestion, picture?: LiveSuggestionPicture) {
  const next = { ...entry };
  delete next.picture;
  return picture ? { ...next, picture } : next;
}
/** One question is on one card, and one the AI left out is offered until the next. */
const without = (
  entries: readonly LiveSuggestion[],
  { id, text }: LiveSuggestion,
  replace?: string,
) =>
  entries.filter(
    (entry) =>
      ![id, replace].includes(entry.id) &&
      entry.text !== text &&
      !entry.skipped,
  );
/** Words that come late never go in front of a newer question. */
const newestFirst = (next: LiveSuggestion, others: readonly LiveSuggestion[]) =>
  [next, ...others]
    .toSorted((a, b) => b.heardAt.localeCompare(a.heardAt))
    .slice(0, MAX_PASSED);

/** `place`: among those that wait, the newest first. */
type Over = (entry: LiveSuggestion, place: number) => boolean;
function leftBehind(entries: readonly LiveSuggestion[], over: Over) {
  let place = 0;
  return entries.map((entry) =>
    !entry.passed && over(entry, place++) ? { ...entry, passed: true } : entry,
  );
}

/** Preserve the card identity and any open editor when a question grows. */
export function createSuggestions(
  services: LiveServices,
  own: OwnSpeech,
  changed: () => void,
) {
  let entries: readonly LiveSuggestion[] = [];
  /** When they asked the newest one that got a card or an answer. */
  let newest = "";
  const asked = ({ heardAt }: Pick<LiveSuggestion, "heardAt">) =>
    void (newest = heardAt > newest ? heardAt : newest);
  const publish = (next: readonly LiveSuggestion[]) => {
    entries = next;
    changed();
  };
  function keep(which: (entry: LiveSuggestion) => boolean) {
    const left = entries.filter(which);
    if (left.length < entries.length) publish(left);
  }
  const waiting = () => entries.filter((entry) => !entry.passed);
  const find = (id?: string) =>
    id ? entries.find((entry) => entry.id === id) : waiting()[0];
  /** Moves the questions the call has left behind out of the way. */
  function pass(over: Over) {
    const next = leftBehind(entries, over);
    if (next.some((entry, index) => entry !== entries[index])) publish(next);
  }
  const old = (entry: LiveSuggestion) => isLate(services, entry, OLD_MS);
  const answered = (since: string) => own.words(since) >= ANSWERED_WORDS;
  return {
    list: () => entries,
    waiting,
    find,
    overtaken: ({ heardAt }: Pick<Utterance, "heardAt">) => heardAt < newest,
    /** The whole question that has these words, also one the call left behind. */
    holding: (text: string) =>
      entries.find((entry) => entry.text.includes(text))?.text,
    /** The person answered some of them aloud, but not the one still being asked. */
    answering: (asking?: string) =>
      pass(({ id, heardAt }) => id !== asking && answered(heardAt)),
    add(
      utterance: Utterance,
      flags: Pick<LiveSuggestion, "closing" | "passed" | "skipped"> = {},
      replace?: string,
    ) {
      const id = replace && !find(replace)?.passed ? replace : services.newId();
      const late = lateness(services, utterance);
      asked(utterance);
      const next = { ...utterance, ...late, ...flags, id };
      publish(newestFirst(next, without(entries, next, replace)));
      pass(
        (entry, place) =>
          place >= MAX_WAITING_QUESTIONS ||
          (place > 0 && speechGapMs(entry, utterance) > NEWER_MS),
      );
      onceOlder(services, { ...next, than: OLD_MS }, () => pass(old));
      return id;
    },
    picture(id: string, picture?: LiveSuggestionPicture) {
      if (!find(id)) return;
      publish(
        entries.map((entry) =>
          entry.id === id ? withPicture(entry, picture) : entry,
        ),
      );
    },
    /** These words went out, maybe from a card. */
    answered({ text }: Pick<Utterance, "text">, card?: string) {
      keep(({ id, text: words }) => id !== card && !text.includes(words));
    },
    /** Answering a newer question leaves the ones before it behind. */
    passBefore({ heardAt }: Pick<LiveSuggestion, "heardAt">) {
      const over = (entry: LiveSuggestion) => entry.heardAt < heardAt;
      asked({ heardAt });
      keep((entry) => !(entry.skipped && over(entry)));
      pass(over);
    },
    take(id?: string) {
      const found = find(id);
      if (found) publish(entries.filter((entry) => entry !== found));
      return found ?? null;
    },
    clear: () => {
      if (entries.length) publish([]);
    },
  };
}
