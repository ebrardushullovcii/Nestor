import {
  type LiveAudioChunkInput,
  type LiveSpeechModel,
  type LiveSpeechWorkerConfig as SpeechConfig,
  LiveSpeechWorkerOutputSchema,
  LiveSpeechWorkerConfigSchema,
  type LiveSpeechWorkerInput,
} from "@nestor/contracts";
import type { LiveRoute, StreamingEngine } from "@nestor/live-assistant";
import { utilityProcess } from "electron";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { speechModelReady } from "./speech-model";

type SpeechWorker = Worker | Electron.UtilityProcess;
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

function launch(file: string, { model, folder, pauseMs }: SpeechConfig) {
  const worker =
    model === "parakeet"
      ? utilityProcess.fork(file, [folder, String(pauseMs)], {
          serviceName: "Live captions",
        })
      : new Worker(file, { workerData: { folder, pauseMs } });
  running.add(worker);
  worker.once("exit", () => running.delete(worker));
  return worker;
}

// Two 96 ms sources can accumulate 576 KiB in nine seconds. On a cold
// Parakeet load under contention allow one extra window (1.125 MiB total).
// Nothing is preallocated and pause still discards the backlog immediately.
const maxPendingPackets = 192;
function audioQueue(
  worker: SpeechWorker,
  fail: (reason: string) => void,
  model: LiveSpeechModel,
) {
  let cold = model === "parakeet";
  let limit = cold ? 2 * maxPendingPackets : maxPendingPackets;
  let waiting: LiveAudioChunkInput[] = [];
  let resetting = false;
  let busy = false;
  let ending = false;
  function pump() {
    if (busy) return;
    // The previous native feed has returned. The port preserves command
    // order, so the next packet sees a fresh microphone decoder.
    if (resetting) {
      send(worker, "reset-microphone");
      resetting = false;
    }
    const next = waiting.shift();
    if (next) {
      busy = true;
      send(worker, { ...next, mimeType: "audio/pcm" });
    } else if (ending) send(worker, null);
  }
  return {
    write(chunk: LiveAudioChunkInput) {
      if (ending) return;
      if (waiting.length >= limit)
        return fail("Speech recognition fell behind.");
      waiting.push(chunk);
      pump();
    },
    resetMicrophone() {
      waiting = waiting.filter((chunk) => chunk.speaker !== "me");
      resetting = true;
      pump();
    },
    caption(chunk: LiveAudioChunkInput) {
      if (resetting && chunk.speaker === "me") return false;
      cold = false;
      return true;
    },
    finishTimeout: () => (cold ? 20_000 : 10_000),
    ready() {
      // Allow an existing backlog to drain before tightening the limit.
      if (!cold && waiting.length === 0) limit = maxPendingPackets;
      busy = false;
      pump();
    },
    finish() {
      ending = true;
      pump();
    },
    clear() {
      waiting.length = 0;
    },
  };
}

function streamingEngine(file: string, config: SpeechConfig): StreamingEngine {
  const name = config.model === "parakeet" ? "Parakeet" : "FastConformer";
  return {
    label: name + " · Live English on this computer",
    open(onCaption, onError) {
      const worker = launch(file, LiveSpeechWorkerConfigSchema.parse(config));
      const queue = audioQueue(worker, fail, config.model);
      let stopped = false;
      let finishing = false;
      let resolve: () => void;
      const done = new Promise<void>((complete) => {
        resolve = complete;
      });
      function stop(cancel: boolean) {
        if (stopped) return;
        stopped = true;
        queue.clear();
        resolve();
        // Never terminate a Node worker during a native ONNX call.
        if (cancel && running.has(worker)) send(worker, "cancel");
        if ("kill" in worker && running.has(worker)) {
          const timer = setTimeout(() => worker.kill(), 5000);
          worker.once("exit", () => clearTimeout(timer));
        }
      }
      function fail(reason: string) {
        if (stopped) return;
        stop(true);
        onError(
          "Live transcription stopped. Pause and resume to retry. " + reason,
        );
      }
      worker.on("message", (raw: unknown) => {
        if (stopped) return;
        const parsed = LiveSpeechWorkerOutputSchema.safeParse(raw);
        if (!parsed.success) return fail("Invalid speech worker response.");
        const message = parsed.data;
        if (!message) return stop(false);
        if (message === "ready") return queue.ready();
        if ("error" in message) return fail(message.error);
        if (queue.caption(message.chunk))
          onCaption(message.chunk, message.text);
      });
      worker.on("error", (error: Error | string) =>
        fail(typeof error === "string" ? error : error.message),
      );
      worker.once("exit", () =>
        fail(
          config.model === "parakeet" && process.platform === "win32"
            ? "Parakeet closed unexpectedly. Check that Microsoft Visual C++ Redistributable x64 14.40 or newer is installed."
            : "The speech worker closed.",
        ),
      );
      return {
        resetMicrophone() {
          if (!stopped && !finishing) queue.resetMicrophone();
        },
        setPause(pauseMs) {
          if (!stopped && !finishing) send(worker, { pauseMs });
        },
        write(chunk) {
          if (!stopped) queue.write(chunk);
        },
        finish() {
          if (!stopped && !finishing) {
            finishing = true;
            queue.finish();
            const timer = setTimeout(
              () => fail("Could not finish the transcript."),
              queue.finishTimeout(),
            );
            void done.then(() => clearTimeout(timer));
          }
          return done;
        },
        close: () => stop(true),
      };
    },
  };
}

export function streamingRoute(
  dir: string,
  config: SpeechConfig,
): LiveRoute<StreamingEngine> {
  const value = streamingEngine(path.join(dir, "speech-worker.cjs"), config);
  return speechModelReady(config.folder, config.model)
    ? { ok: true, label: value.label, value }
    : {
        ok: false,
        label: value.label,
        detail: "Download the English speech model in Settings.",
      };
}
