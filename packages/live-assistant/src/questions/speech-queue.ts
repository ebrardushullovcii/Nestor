import type { Intent, Utterance } from "../language/speech";

/** Something they said, from its first pause until it is decided. */
export interface Said {
  speech: Utterance;
  /** Aborted when they went on talking and these words changed. */
  readonly signal: AbortSignal;
  /** What it means, next to everything decided before it. Null when that takes a check after all. */
  verdict?: (() => Intent | null) | undefined;
  finished: boolean;
}

interface Events {
  /** They paused. Often the end, so everything that takes time starts here. */
  readonly start: (said: Said) => void;
  /** Its time has come, and only now it turns out to need a check. */
  readonly unsure: (said: Said) => void;
  /** Decided at a pause, with nothing before it still open. They may go on. */
  readonly early: (speech: Utterance, verdict: Intent) => void;
  readonly changed: () => void;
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
    const { said, controller } = last;
    if (said.speech.text === speech.text)
      // Who said it can be known only by now.
      return Object.assign(said, { speech });
    controller.abort();
    items.pop();
    on.changed();
    return;
  }
  function advance() {
    for (let next = items[0]?.said; next?.finished; next = items[0]?.said) {
      if (!next.verdict) break;
      const verdict = next.verdict();
      if (!verdict)
        return on.unsure(Object.assign(next, { verdict: undefined }));
      items.shift();
      on.decided(next.speech, verdict);
    }
    tell();
  }
  return {
    // A queued question check also keeps the queue busy, even in silence.
    isSpeaking: () => speaking,
    speaking: (active: boolean) => {
      speaking = active;
      // A final read can be empty or the words may have gone out manually.
      // Discard the provisional read so it cannot block later questions.
      const last = items.at(-1);
      if (!active && last && !last.said.finished) {
        last.controller.abort();
        items.pop();
        on.changed();
      }
      tell();
    },
    settled: (speech: Utterance) => {
      if (!open(speech)) begin(speech);
    },
    finished: (speech: Utterance) => {
      (open(speech) ?? begin(speech)).finished = true;
      advance();
    },
    decide: (said: Said, verdict: () => Intent | null) => {
      if (said.signal.aborted) return;
      said.verdict = verdict;
      const now = !said.finished && items[0]?.said === said && verdict();
      if (now) on.early(said.speech, now);
      advance();
    },
    /** Still to be decided, or shown while they may go on. */
    said: () => items.map(({ said }) => said),
    /** Some of it went out, and only what they added still waits. */
    cut: (unasked: (speech: Utterance) => Utterance | null) => {
      for (const item of items.splice(0)) {
        const { speech, finished } = item.said;
        const rest = unasked(speech);
        if (rest?.text === speech.text) {
          // What its beginning was asked in can have been dismissed.
          item.said.speech = rest;
          items.push(item);
        } else {
          item.controller.abort();
          if (rest) begin(rest).finished = finished;
        }
      }
      advance();
    },
    clear: () => {
      for (const { controller } of items) controller.abort();
      items = [];
    },
  };
}
