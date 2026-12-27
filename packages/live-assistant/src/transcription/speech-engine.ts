import type { LiveAudioChunkInput, LiveCaptionDelay } from "@nestor/contracts";
import { captionDelay } from "./caption-delay";
import { engineFailures } from "./engine-failures";
import { engineRun, type LaunchSpeech, type SpeechEvents } from "./engine-run";
import { soundBacklog, type SoundSpan } from "./sound-backlog";
import { unreadWords } from "./unread-words";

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
      { sound, end, missing },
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
  }: {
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
    write(chunk: LiveAudioChunkInput) {
      if (end.begun()) return;
      missing(sound.add(chunk));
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
