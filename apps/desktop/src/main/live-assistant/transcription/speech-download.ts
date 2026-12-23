import type { LiveSpeechDownload } from "@nestor/contracts";
import { plainFailure } from "@nestor/live-assistant";
import { installSpeechModel, removeUnfinished } from "./speech-model";

/** The one download of the speech model, wherever it was started. */
export interface SpeechDownload {
  readonly state: () => LiveSpeechDownload;
  /** Joins the download that is running, if there is one. */
  readonly install: () => Promise<void>;
}

export function createSpeechDownload(
  folder: string,
  tell: (now: LiveSpeechDownload) => void,
  installed: () => void,
): SpeechDownload {
  let now: LiveSpeechDownload = { state: "idle" };
  let running: Promise<void> | null = null;
  const tidied = removeUnfinished(folder);
  function change(next: LiveSpeechDownload) {
    now = next;
    tell(next);
  }
  async function run() {
    change({ state: "running", percent: 0 });
    try {
      await tidied;
      await installSpeechModel(folder, (percent) =>
        change({ state: "running", percent }),
      );
    } catch (error) {
      change({ state: "failed", message: plainFailure(error) });
      throw error;
    }
    // First that it can listen, so no window offers the download again.
    installed();
    change({ state: "idle" });
  }
  return {
    state: () => now,
    install: () =>
      (running ??= run().finally(() => {
        running = null;
      })),
  };
}
