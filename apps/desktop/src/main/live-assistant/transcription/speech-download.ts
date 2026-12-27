import type { LiveSpeechDownload } from "@nestor/contracts";
import { plainFailure } from "@nestor/live-assistant";
import {
  installSpeechModel,
  removeDamaged,
  removeUnfinished,
} from "./speech-model";

/** The one download of the speech model, wherever it was started. */
export interface SpeechDownload {
  readonly state: () => LiveSpeechDownload;
  /** Joins the download that is running, if there is one. */
  readonly install: () => Promise<void>;
  /** The model can't be opened. A damaged one goes, so it is offered again. */
  readonly check: () => void;
}

export function createSpeechDownload(
  folder: string,
  tell: (now: LiveSpeechDownload) => void,
  changed: () => void,
): SpeechDownload {
  let now: LiveSpeechDownload = { state: "idle" };
  let running: Promise<void> | null = null;
  const tidied = removeUnfinished(folder);
  /** Once for each download: a sound model that can't be opened has another reason. */
  let checked: Promise<void> | undefined;
  function change(next: LiveSpeechDownload) {
    now = next;
    tell(next);
  }
  async function run() {
    change({ state: "running", percent: 0 });
    try {
      await tidied;
      await checked;
      await installSpeechModel(folder, (percent) =>
        change({ state: "running", percent }),
      );
    } catch (error) {
      change({ state: "failed", message: plainFailure(error) });
      throw error;
    }
    checked = undefined;
    // First that it can listen, so no window offers the download again.
    changed();
    change({ state: "idle" });
  }
  return {
    state: () => now,
    install: () =>
      (running ??= run().finally(() => {
        running = null;
      })),
    check() {
      if (running) return;
      checked ??= removeDamaged(folder).then(
        (removed) => {
          if (removed) changed();
        },
        (error: unknown) =>
          console.error("[Captions] Couldn’t remove a damaged model.", error),
      );
    },
  };
}
