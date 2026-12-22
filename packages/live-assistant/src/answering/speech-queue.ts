import type { Utterance } from "../transcription/their-phrases";
import type { Intent } from "./question-intent";

/** Something they said, from its first pause until it is decided. */
export interface Said {
  readonly speech: Utterance;
  /** Aborted when they went on talking and these words changed. */
  readonly signal: AbortSignal;
  verdict?: Intent;
  finished: boolean;
}

interface Events {
  /** They paused. Often the end, so everything that takes time starts here. */
  readonly start: (said: Said) => void;
  /** Decided at a pause, with nothing before it still open. They may go on. */
  readonly early: (speech: Utterance, verdict: Intent) => void;
  readonly changed: () => void;
  /** Finished, but not decided yet. */
  readonly undecided: (speech: Utterance) => void;
  readonly decided: (speech: Utterance, verdict: Intent) => void;
  /** A voice, or words still to be decided. */
  readonly busy: (active: boolean) => void;
}

/** Hands on what they say in the order they said it, however long each check takes. */
export function speechQueue(on: Events) {
  let items: { said: Said; controller: AbortController }[] = [];
  let speaking = false;
  const tell = () => on.busy(speaking || items.length > 0);

  function begin(speech: Utterance) {
    const controller = new AbortController();
    const said: Said = { speech, signal: controller.signal, finished: false };
    items.push({ said, controller });
    on.start(said);
    return said;
  }
  /** The words of the last pause, unless they have changed since. */
  function open(speech: Utterance) {
    const last = items.at(-1);
    if (!last || last.said.finished) return;
    if (last.said.speech.text === speech.text) return last.said;
    last.controller.abort();
    items.pop();
    on.changed();
    return;
  }
  function advance() {
    for (let next = items[0]?.said; next?.finished; next = items[0]?.said) {
      if (!next.verdict) {
        on.undecided(next.speech);
        break;
      }
      items.shift();
      on.decided(next.speech, next.verdict);
    }
    tell();
  }
  return {
    speaking: (active: boolean) => {
      speaking = active;
      tell();
    },
    settled: (speech: Utterance) => {
      if (!open(speech)) begin(speech);
    },
    finished: (speech: Utterance) => {
      const said = open(speech) ?? begin(speech);
      said.finished = true;
      advance();
    },
    decide: (said: Said, verdict: Intent) => {
      if (said.signal.aborted) return;
      said.verdict = verdict;
      if (!said.finished && items[0]?.said === said)
        on.early(said.speech, verdict);
      advance();
    },
    last: () => items.at(-1)?.said.speech,
    clear: () => {
      for (const { controller } of items) controller.abort();
      items = [];
    },
  };
}
