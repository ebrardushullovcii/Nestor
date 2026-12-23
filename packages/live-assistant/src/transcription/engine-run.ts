import type {
  LiveAudioChunkInput,
  LiveSpeechWorkerInput,
  LiveSpeechWorkerOutput,
} from "@nestor/contracts";
import type { soundBacklog } from "./sound-backlog";

type SpokenWords = Extract<LiveSpeechWorkerOutput, { chunk: unknown }>;

/** One process that turns sound into words. */
interface SpeechProcess {
  send(this: void, input: LiveSpeechWorkerInput): void;
  /** `now`: it no longer answers, so asking it to close is no use. */
  stop(this: void, now: boolean): void;
}
export type LaunchSpeech = (on: {
  message: (output: LiveSpeechWorkerOutput) => void;
  exit: (reason: string) => void;
}) => SpeechProcess;

export interface SpeechEvents {
  readonly caption: (heard: SpokenWords) => void;
  /** This sound has been read. */
  readonly read: (chunk: LiveAudioChunkInput) => void;
  readonly microphoneReset: () => void;
  readonly clock: () => number;
}

interface Run extends SpeechEvents {
  readonly launch: LaunchSpeech;
  readonly sound: ReturnType<typeof soundBacklog>;
  readonly ending: () => boolean;
  readonly passed: (chunk: LiveAudioChunkInput | undefined) => void;
  /** Every phrase before a rest is written down. The engine closes by itself. */
  readonly rested: () => void;
  readonly fail: (reason: string, now?: boolean) => void;
}

/** Drafts are left out from here on, which makes reading several times faster. */
const LATE_MS = 2000;
/**
 * Seconds without any sign of life. A busy computer has taken 7 s for one packet and
 * finished it, so this is well above. The first packet waits for the model to load.
 */
const HUNG = 30;
/** The person is waiting for the call to end. The sound is read again anyway. */
const HUNG_AT_END = 10;
const LOADING = 60;

function runLog({ clock, sound }: Run) {
  const startedAt = clock();
  let packetAt = 0;
  let slowest = 0;
  const seconds = (ms: number) => Math.round(ms / 1000) + " s";
  return {
    sent: () => {
      packetAt = clock();
    },
    answered: () => {
      slowest = Math.max(slowest, clock() - packetAt);
    },
    write: (why: string, read: number) =>
      console.warn(
        `[Captions] ${why} Ran ${seconds(clock() - startedAt)}, read ${read} packets, slowest ${slowest} ms, captions ${seconds(sound.behindMs(clock()))} behind.`,
      ),
  };
}

/** One engine from its launch to its end. It gets one packet at a time. */
export function engineRun(run: Run) {
  const { sound } = run;
  const log = runLog(run);
  let live = true;
  let busy = false;
  let read = 0;
  let silent = 0;
  const engine = run.launch({
    message: (output) => live && receive(output),
    // Whatever a replaced engine still says no longer counts.
    exit: (reason) => live && run.fail(reason),
  });
  function send(input: LiveSpeechWorkerInput) {
    busy = true;
    silent = 0;
    log.sent();
    engine.send(input);
  }
  function pump(): void {
    if (busy || !live) return;
    const next = sound.next();
    if (next === "rest") return send(null);
    if (next === "reset-microphone") {
      engine.send(next);
      run.microphoneReset();
      return pump();
    }
    if (!next) return;
    const late = sound.behindMs(run.clock()) > LATE_MS;
    send({ ...next, mimeType: "audio/pcm", late });
  }
  function receive(output: LiveSpeechWorkerOutput) {
    silent = 0;
    if (output === null) return run.rested();
    if (output === "ready") return ready();
    if ("error" in output) return run.fail(output.error);
    sound.heard(output.chunk, !!output.chunk.endOfUtterance);
    run.caption(output);
  }
  function ready() {
    const packet = sound.read();
    log.answered();
    busy = false;
    read++;
    run.passed(packet);
    if (packet) run.read(packet);
    pump();
  }
  pump();
  return {
    pump,
    worked: () => read > 0,
    /** Once a second. A slow engine still answers; a stuck one never does. */
    tick(patience: number) {
      const hung = run.ending() ? HUNG_AT_END : HUNG;
      if (!busy || ++silent < (read ? hung : LOADING) * patience) return;
      run.fail(`No answer for ${silent} s.`, true);
    },
    stop(why: string, now = false) {
      live = false;
      log.write(why, read);
      engine.stop(now);
    },
  };
}
