/** Something they said, from start to pause. */
export interface Utterance {
  /** Only the phrases belonging to this question, even across pauses. */
  readonly spans?: readonly { startedAt: string; heardAt: string }[];
  /** An alternate reading only for the question this corrects. */
  readonly revision?: { before: string; revised: string };
  readonly utteranceId: string;
  readonly text: string;
  readonly startedAt?: string;
  readonly heardAt: string;
  /** Its last word. It counts as heard only after a silence, in which a reply can already fall. */
  readonly saidAt?: string;
  readonly speakerName?: string;
  readonly mixed?: boolean;
  /** Probably not English, so wait for a person before answering. */
  readonly unclear?: boolean;
  /** What is left of a phrase of which the beginning was asked, or dismissed. */
  readonly rest?: {
    /** The beginning. */
    readonly after: string;
    /** The question it was in, in the words known now. None when dismissed. */
    readonly asked?: string;
  };
}

export type Intent = {
  kind: "new" | "continue" | "ignore" | "wait";
  visual: boolean;
  scope?: "current" | "sequence" | "unfolding" | undefined;
};

export interface Question extends Utterance {
  /** The earlier utterance whose spelling changed on a joint read. */
  revises?: string;
  visual: boolean;
  scope?: Intent["scope"];
  continued: boolean;
  /** Clearly a request by its own words. */
  plain: boolean;
  /** It stood on a card, so the person expects its answer. */
  seen?: boolean;
  update: boolean;
  /** What they had said of the same phrase before it, which is no part of it. */
  behind?: string;
  changed?: boolean;
}

export type Topic = {
  speech: Question;
  /** Everyone with words in it, by name where it is known. All can add to it. */
  speakers: readonly (string | undefined)[];
  /** The phrases its words are from. */
  phrases: readonly string[];
  card: string | undefined;
  sent: boolean;
  incomplete: boolean;
  /** What they set up behind its question, which its card doesn't show. The next question may be what it is for. */
  setUp?: { readonly topic: Topic; readonly behind: Question } | undefined;
  /** From when on what the person says is a reply to its question. None while it is only a set-up. */
  since: string | undefined;
  /** The newer one that has its words. */
  follower?: Topic;
  /** The person stopped its answer, so nothing answers it by itself. */
  stopped?: boolean | undefined;
  /** With the card its words were on. */
  dismissed?: boolean;
};

// Recognition and network queues can delay either result independently.
export function speechGapMs(
  previous: Pick<Utterance, "heardAt">,
  next: Pick<Utterance, "startedAt" | "heardAt">,
) {
  return Math.max(
    0,
    Date.parse(next.startedAt ?? next.heardAt) - Date.parse(previous.heardAt),
  );
}

export const samePhrase = (
  a: Utterance | undefined,
  b: Utterance | undefined,
) => !!a && a.utteranceId === b?.utteranceId;

export const joinWords = (...texts: (string | undefined)[]) =>
  texts.filter(Boolean).join(" ");
