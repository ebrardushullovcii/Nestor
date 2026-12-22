import type { LiveAudioChunkInput, LiveCaptionDelay } from "@nestor/contracts";
import { captionDelay } from "./caption-delay";
import { engineFailures } from "./engine-failures";
import { engineRun, type LaunchSpeech, type SpeechEvents } from "./engine-run";
import { soundBacklog, type SoundSpan } from "./sound-backlog";

export type SpeechStream = ReturnType<typeof speechEngine>;

/** After "End call" the last words get this long. */
const FINISH_MS = 60_000;

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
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
};

/**
 * Reads the call's sound with one engine at a time. A slow engine only makes
 * the words late. One that stops or hangs is replaced, and the next one gets
 * every phrase without final words again from its start.
 */
export function speechEngine(launch: LaunchSpeech, events: Events) {
  const sound = soundBacklog();
  const failures = engineFailures();
  const delay = captionDelay(events.delay);
  const finished = deferred();
  let engine: ReturnType<typeof engineRun> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
  let closed = false;
  const timer = setInterval(tick, 1000);

  function tick() {
    delay.update(sound.behindMs(events.clock()));
    engine?.tick(failures.patience());
  }
  function start() {
    clearTimeout(retry);
    retry = undefined;
    engine = launched({
      ...events,
      launch,
      sound,
      ending: () => ending,
      fail,
      finished: () => close(false),
      passed(packet) {
        failures.passed(packet);
        delay.working();
      },
    });
    if (!engine) fail("Captions couldn’t start.");
  }
  function fail(reason: string, now = false) {
    const worked = !!engine?.worked();
    engine?.stop("Engine replaced. " + reason, now);
    engine = undefined;
    const lost = failures.add(sound.current(), worked) && sound.skipPhrase();
    if (lost) events.missing(lost);
    sound.rewind();
    if (ending && failures.hopeless()) return close(true);
    delay.failed(failures.count(), reason);
    retry = setTimeout(start, failures.wait());
  }
  /** `told`: what is still unread is marked in the transcript. */
  function close(told: boolean) {
    if (closed) return;
    closed = true;
    const left = told ? sound.left() : null;
    clearInterval(timer);
    clearTimeout(retry);
    clearTimeout(limit);
    engine?.stop(ending ? "Call ended." : "Captions paused or restarted.");
    sound.clear();
    delay.clear();
    if (left) events.missing(left);
    finished.resolve();
  }
  start();
  return {
    write(chunk: LiveAudioChunkInput) {
      if (closed || ending) return;
      const lost = sound.add(chunk);
      if (lost) events.missing(lost);
      engine?.pump();
    },
    resetMicrophone() {
      sound.resetMicrophone();
      engine?.pump();
    },
    /** The person asked; no more waiting for the next attempt. */
    retry: () => retry && start(),
    finish() {
      if (!ending) limit = setTimeout(() => close(true), FINISH_MS);
      ending = true;
      engine?.pump();
      return finished.promise;
    },
    close,
  };
}
