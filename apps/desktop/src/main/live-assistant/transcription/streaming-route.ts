import {
  type LiveSpeechWorkerOptions as SpeechConfig,
  LiveSpeechWorkerOutputSchema,
  LiveSpeechWorkerOptionsSchema,
  type LiveSpeechWorkerInput,
} from "@nestor/contracts";
import type { LiveRoute, StreamingEngine } from "@nestor/live-assistant";
import { utilityProcess } from "electron";
import os from "node:os";
import path from "node:path";
import { speechModelReady } from "./speech-model";

type SpeechWorker = Electron.UtilityProcess;
function send(worker: SpeechWorker, input: LiveSpeechWorkerInput) {
  worker.postMessage(input);
}

const running = new Set<SpeechWorker>();

export async function waitForSpeechWorkers() {
  await Promise.all(
    Array.from(
      running,
      (worker) =>
        new Promise<void>((resolve) => {
          worker.once("exit", () => resolve());
        }),
    ),
  );
}

/**
 * Beside a video call Windows let captions fall 1.5 s behind at normal
 * priority, and 0.2 s at this one. A Mac allows no such change.
 */
const PRIORITY = os.constants.priority.PRIORITY_ABOVE_NORMAL;
function favour(pid: number | undefined) {
  if (process.platform !== "win32" || !pid) return;
  try {
    os.setPriority(pid, PRIORITY);
  } catch (error) {
    console.warn("[Captions] Couldn’t raise the priority.", error);
  }
}

function launch(file: string, { folder }: SpeechConfig) {
  const worker = utilityProcess.fork(file, [folder], {
    serviceName: "Live captions",
  });
  running.add(worker);
  worker.once("spawn", () => favour(worker.pid));
  worker.once("exit", () => running.delete(worker));
  // Without a listener this would throw. The process exits right after it.
  worker.on("error", (type, location) =>
    console.error("[Captions] The speech process failed.", type, location),
  );
  return worker;
}

/** Finishes the native call it is in, then closes by itself. */
const CLOSE_MS = 5000;
/** A process stuck in native code ignores a polite request. */
const KILL_MS = 2000;

/**
 * On a busy computer the process can be gone long before Electron says so.
 * The replacement doesn't wait for either.
 */
function forceClose(worker: SpeechWorker, pid: number | undefined) {
  if (!pid || !running.has(worker)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH")
      console.warn("[Captions] The stopped speech process was already gone.");
    else console.error("[Captions] Couldn’t stop the speech process.", error);
  }
}

function stopWorker(worker: SpeechWorker, now: boolean) {
  if (!running.has(worker)) return;
  const { pid } = worker;
  if (!now) send(worker, "cancel");
  const polite = setTimeout(() => worker.kill(), now ? 0 : CLOSE_MS);
  const forced = setTimeout(
    () => forceClose(worker, pid),
    (now ? 0 : CLOSE_MS) + KILL_MS,
  );
  worker.once("exit", () => {
    clearTimeout(polite);
    clearTimeout(forced);
  });
}

const UNOPENED = "The speech model on this computer can’t be opened.";
const CLOSED =
  process.platform === "win32"
    ? `${UNOPENED} Check that Microsoft Visual C++ Redistributable x64 14.40 or newer is installed.`
    : UNOPENED;

function streamingEngine(
  file: string,
  config: SpeechConfig,
  unopened: () => void,
): StreamingEngine {
  return {
    label: "Parakeet · Live English on this computer",
    launch({ message, exit }) {
      const worker = launch(file, LiveSpeechWorkerOptionsSchema.parse(config));
      let opened = false;
      let stopped = false;
      // Its own reason has paths and codes in it, so only the log gets that.
      function failed(told: string, reason: string) {
        if (stopped) return;
        console.error("[Captions] The speech process failed.", reason);
        if (opened) return exit("The speech process failed.");
        unopened();
        exit(told);
      }
      worker.on("message", (raw: unknown) => {
        const output = LiveSpeechWorkerOutputSchema.safeParse(raw);
        if (!output.success)
          return exit("The speech model sent something unreadable.");
        const { data } = output;
        if (typeof data === "object" && data && "error" in data)
          return failed(UNOPENED, data.error);
        opened = true;
        message(data);
      });
      worker.once("exit", (code) => failed(CLOSED, `It closed (${code}).`));
      return {
        send: (input) => send(worker, input),
        stop(now) {
          stopped = true;
          stopWorker(worker, now);
        },
      };
    },
  };
}

export function streamingRoute(
  dir: string,
  config: SpeechConfig,
  /** Its model is there, but can't be opened. */
  unopened: () => void,
): LiveRoute<StreamingEngine> {
  const file = path.join(dir, "speech-worker.cjs");
  const value = streamingEngine(file, config, unopened);
  return speechModelReady(config.folder)
    ? { ok: true, label: value.label, value }
    : {
        ok: false,
        label: value.label,
        detail: "Download the speech model to transcribe calls.",
      };
}
