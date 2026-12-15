import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { LiveRoute, StreamingEngine } from "@nestor/live-assistant";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { speechModelReady } from "./speech-model";

interface Caption {
  chunk: LiveAudioChunkInput;
  text: string;
}

function streamingEngine(
  workerFile: string,
  folder: string,
  pauseMs: number,
): StreamingEngine {
  return {
    label: "Live English · on this computer",
    open(onCaption, onError) {
      const worker = new Worker(workerFile, {
        workerData: { folder, pauseMs },
      });
      let stopped = false;
      let resolve: () => void;
      const done = new Promise<void>((complete) => {
        resolve = complete;
      });
      function close() {
        if (stopped) return;
        stopped = true;
        resolve();
        void worker.terminate();
      }
      function fail(reason: string) {
        if (stopped) return;
        close();
        onError(
          "Live transcription stopped. Pause and resume to retry. " + reason,
        );
      }
      worker.on("message", (message: Caption | null) => {
        if (stopped) return;
        if (!message) return close();
        onCaption(message.chunk, message.text);
      });
      worker.on("error", (error: Error) => fail(error.message));
      worker.on("exit", () => fail("The speech worker closed."));
      return {
        write(chunk) {
          if (!stopped) worker.postMessage(chunk);
        },
        finish() {
          if (!stopped) {
            worker.postMessage(null);
            const timer = setTimeout(
              () => fail("Could not finish the transcript."),
              5000,
            );
            void done.then(() => clearTimeout(timer));
          }
          return done;
        },
        close,
      };
    },
  };
}

export function streamingRoute(
  dir: string,
  folder: string,
  pauseMs: number,
): LiveRoute<StreamingEngine> {
  const value = streamingEngine(
    path.join(dir, "speech-worker.cjs"),
    folder,
    pauseMs,
  );
  return speechModelReady(folder)
    ? { ok: true, label: value.label, value }
    : {
        ok: false,
        label: value.label,
        detail: "Download the English speech model in Settings.",
      };
}
