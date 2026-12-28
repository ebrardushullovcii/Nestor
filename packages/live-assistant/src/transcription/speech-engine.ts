import type { LiveAudioChunkInput, LiveCaptionDelay } from "@nestor/contracts";
import type { LaunchSpeech } from "../ports";
import { engineRun, type SpeechEvents } from "./engine-run";
import { soundBacklog, type SoundSpan, type Waiting } from "./sound-backlog";

export type SpeechStream = ReturnType<typeof speechEngine>;

/** After "End call" the last words get this long. */
const FINISH_MS = 60_000;

/** The last words get their time, but not forever. */
function callEnd(close: () => void) {
  let limit: ReturnType<typeof setTimeout> | undefined;
  let resolve: () => void = () => undefined;
  const finished = new Promise<void>((done) => {
    resolve = done;
  });
  return {
    begun: () => limit !== undefined,
    begin() {
      limit ??= setTimeout(close, FINISH_MS);
      return finished;
    },
    done() {
      clearTimeout(limit);
      resolve();
    },
  };
}

/** It starts from a timer, where nobody else would notice a failure. */
function launched(run: Parameters<typeof engineRun>[0]) {
  try {
    return engineRun(run);
  } catch (error) {
    console.error("[Captions] Couldn’t start.", error);
    return undefined;
  }
}

type Events = SpeechEvents & {
  readonly delay: (delay: LiveCaptionDelay | null) => void;
  /** Words that will never come. */
  readonly missing: (span: SoundSpan) => void;
  /** Everything heard is written down. */
  readonly rested: () => void;
};

/**
 * Reads the call's sound with one engine at a time. A slow engine only makes
 * the words late. One that stops or hangs is replaced, and the next one gets
 * every phrase without final words again from its start. After a rest, which
 * takes an engine to its end, the next sound gets a new one.
 */
export function speechEngine(launch: LaunchSpeech, events: Events) {
  const sound = soundBacklog();
  const unread = unreadWords(sound, events);
  const failures = engineFailures();
  const delay = captionDelay(events.delay);
  const end = callEnd(close);
  let engine: ReturnType<typeof engineRun> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const timer = setInterval(() => {
    delay.update(sound.behindMs(events.clock()));
    engine?.tick(failures.patience());
  }, 1000);
  const missing = (span: SoundSpan | null) => {
    if (span) events.missing(span);
  };

  function start() {
    clearTimeout(retry);
    retry = undefined;
    engine = launched({
      ...unread.events,
      launch,
      sound,
      ending: end.begun,
      fail,
      rested,
      passed(item) {
        failures.passed(item);
        delay.working();
      },
    });
    if (!engine) fail("Captions couldn’t start.");
  }
  function stop(why: string, now = false) {
    engine?.stop(why, now);
    engine = undefined;
  }
  function rested() {
    stop("Everything heard is written down.");
    if (sound.rested()) return start();
    delay.clear();
    events.rested();
    if (end.begun()) close();
  }
  function fail(reason: string, now = false) {
    const worked = !!engine?.worked();
    stop("Engine replaced. " + reason, now);
    if (failures.add(sound.current(), worked)) missing(sound.skipPhrase());
    sound.rewind();
    if (end.begun() && failures.hopeless()) return close();
    delay.failed(failures.count(), reason);
    retry = setTimeout(start, failures.wait());
  }
  /** What is still unread is marked in the transcript. */
  function close() {
    if (closed) return;
    closed = true;
    const left = sound.left();
    clearInterval(timer);
    clearTimeout(retry);
    stop("Call ended.");
    sound.clear();
    delay.clear();
    missing(left);
    end.done();
  }
  return {
    ...soundIn(
      { sound, end, missing, clock: events.clock },
      {
        idle: () => !engine && !retry,
        start,
        again: () => retry && start(),
        pump: () => engine?.pump(),
        close,
      },
    ),
    /** For what they have said by now. Undefined when all its words are there. */
    unread: unread.wait,
    close,
  };
}

/** What the call hands to the engine that reads it. */
function soundIn(
  {
    sound,
    end,
    missing,
    clock,
  }: {
    clock: () => number;
    sound: ReturnType<typeof soundBacklog>;
    end: ReturnType<typeof callEnd>;
    missing: (span: SoundSpan | null) => void;
  },
  reader: {
    /** Nothing is being read, and nothing waits for another attempt. */
    idle: () => boolean;
    start: () => void;
    /** No more waiting for the next attempt. */
    again: () => void;
    pump: () => void;
    close: () => void;
  },
) {
  function mark(which: Parameters<typeof sound.mark>[0]) {
    if (reader.idle()) return;
    sound.mark(which);
    reader.pump();
  }
  const rest = () => mark("rest");
  return {
    newerSpeech: sound.words.newer,
    write(chunk: LiveAudioChunkInput) {
      if (end.begun()) return;
      missing(sound.add(chunk, clock()));
      if (reader.idle()) reader.start();
      else reader.pump();
    },
    /** The person asked. */
    retry: reader.again,
    /** What was heard until now is still written down, and ends here. */
    rest,
    /** The same for the person's own words only. The other side goes on. */
    endMicrophone: () => mark("end-microphone"),
    finish() {
      rest();
      const finished = end.begin();
      if (reader.idle()) reader.close();
      // The next attempt can be 30 seconds away, and the call can't close before it.
      else reader.again();
      return finished;
    },
  };
}

/** Engines that may stop at the same sound before it is skipped. */
const ATTEMPTS = 3;
const RETRY_MS = [0, 1000, 3000, 10_000, 30_000] as const;

/** Counts the engines that stop, and where. */
function engineFailures() {
  let count = 0;
  let same = 0;
  let at: Waiting | undefined;
  return {
    count: () => count,
    /** Until the next attempt. */
    wait: () => RETRY_MS[Math.min(count, RETRY_MS.length) - 1] ?? 0,
    /** Nothing works, so more attempts are unlikely to help. */
    hopeless: () => count >= ATTEMPTS,
    /** Each engine that hangs at the same sound gives the next one longer. */
    patience: () => 2 ** same,
    /** `worked`: this engine had read other sound. True when no engine gets past `item`. */
    add(item: Waiting | undefined, worked: boolean) {
      count++;
      same = !worked ? 0 : item && item === at ? same + 1 : 1;
      at = item;
      if (same < ATTEMPTS) return false;
      at = undefined;
      same = 0;
      return true;
    },
    /** Past the sound where the last one stopped, so all is well again. */
    passed(item: Waiting | undefined) {
      if (at && item !== at) return;
      at = undefined;
      count = same = 0;
    },
  };
}

/** Then a press goes out with the words there are. */
const PATIENCE_MS = 1500;

/** Lets a press wait for what they had already said by then. */
function unreadWords<E extends SpeechEvents>(
  { words }: ReturnType<typeof soundBacklog>,
  events: E,
) {
  let waiting: { until: string; done: () => void }[] = [];
  function check() {
    for (const { until, done } of waiting) if (words.reach(until)) done();
  }
  return {
    /** Undefined when their words are there. */
    wait: (): Promise<void> | undefined => {
      const until = words.missing(events.clock());
      if (!until) return undefined;
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(limit);
          waiting = waiting.filter((one) => one !== entry);
          resolve();
        };
        const entry = { until, done };
        const limit = setTimeout(done, PATIENCE_MS);
        waiting = [...waiting, entry];
      });
    },
    events: {
      ...events,
      caption: (heard) => {
        events.caption(heard);
        check();
      },
      read: (chunk) => {
        events.read(chunk);
        check();
      },
    } satisfies E,
  };
}

/** Shown from here until they are nearly level again. */
const SHOW_MS = 2000;
const HIDE_MS = 1000;
/** Loading the model at the start of a call is normal. */
const LOADING_MS = 3000;

const ago = (ms: number) =>
  ms < 90_000 ? Math.round(ms / 1000) + " s" : Math.round(ms / 60_000) + " min";

/** Says how far the words are behind the call, and stops when they aren’t. */
function captionDelay(publish: (delay: LiveCaptionDelay | null) => void) {
  let shown: LiveCaptionDelay | null = null;
  let worked = false;
  let stopped = "";
  function show(next: LiveCaptionDelay | null) {
    if (next?.message === shown?.message) return;
    shown = next;
    publish(next);
  }
  function current(ms: number): LiveCaptionDelay | null {
    if (stopped)
      return {
        state: "stopped",
        message:
          "Captions stopped. Nestor keeps the sound and tries again." +
          (worked ? "" : " " + stopped),
      };
    if (!worked)
      return ms > LOADING_MS
        ? { state: "starting", message: "Captions are starting…" }
        : null;
    return ms > (shown ? HIDE_MS : SHOW_MS)
      ? {
          state: "behind",
          message: `Captions are ${ago(ms)} behind, catching up`,
        }
      : null;
  }
  return {
    update: (ms: number) => show(current(ms)),
    working() {
      worked = true;
      stopped = "";
    },
    /** One engine that stops is replaced at once, so it only counts as a delay. */
    failed(times: number, reason: string) {
      if (times > (worked ? 2 : 1)) stopped = reason;
    },
    clear: () => show(null),
  };
}
