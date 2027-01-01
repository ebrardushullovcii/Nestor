import { readFile, stat } from "node:fs/promises";

import type { JobFinderActivityControl } from "@nestor/contracts";
import {
  RESET_IN_PROGRESS_PAUSE,
  createActivityControlStore,
  resetJobStore,
} from "@nestor/db/job-store";
import { getJobFinderResetIntentFilePath } from "../paths";
import {
  MAX_RESET_INTENT_MARKER_BYTES,
  parseResetIntentMarker,
  recordStartupResetRecoveryFact,
  type JobFinderResetIntent,
} from "./reset-intent-marker";

export {
  getJobFinderStartupResetRecoveryFact,
  type JobFinderResetIntent,
  type JobFinderResetIntentEntry,
} from "./reset-intent-marker";
import { getEmbeddedBrowser } from "../../browser/embedded-browser";
import { discardJobSearch } from "../../job-commands";
import { getJobStore } from "../../job-store";
import {
  isNodeFileSystemNotFoundError,
  moveResetIntentSourcesToTrash,
  removeResetIntentMarker,
  removeResetTrashDirectory,
  beginJobFinderWorkspaceResetFileMoves,
} from "./reset-file-moves";
import {
  sweepStaleJobFinderResetArtifacts,
  quarantineInvalidResetIntentMarker,
} from "./reset-artifacts";

export type JobFinderResetRecoveryOutcome =
  | { status: "idle" }
  | { status: "completed"; token: string }
  | {
      status: "quarantined";
      reason: "malformed" | "oversized" | "with_pending_trash";
      quarantinedFileName: string | null;
    };

export async function completeJobFinderWorkspaceReset(
  intent: JobFinderResetIntent,
): Promise<void> {
  await removeResetIntentMarker();
  await removeResetTrashDirectory(intent.token);
  await sweepStaleJobFinderResetArtifacts();
}

export async function recoverPendingJobFinderWorkspaceReset(): Promise<JobFinderResetRecoveryOutcome> {
  let outcome: JobFinderResetRecoveryOutcome;
  try {
    outcome = await recoverPendingJobFinderWorkspaceResetOutcome();
  } catch (error) {
    recordStartupResetRecoveryFact({
      status: "degraded",
      reason: "reset_recovery_failed",
      quarantinedFileName: null,
    });
    console.warn(
      "[Desktop] Startup could not finish a pending Job Finder workspace reset; recovery paused with workspace files retained. Contact support before removing anything.",
      error,
    );
    throw error;
  }
  recordStartupResetRecoveryOutcome(outcome);
  await sweepStaleJobFinderResetArtifacts();
  return outcome;
}

async function recoverPendingJobFinderWorkspaceResetOutcome(): Promise<JobFinderResetRecoveryOutcome> {
  const markerPath = getJobFinderResetIntentFilePath();

  let markerStats;
  try {
    markerStats = await stat(markerPath);
  } catch (error) {
    if (isNodeFileSystemNotFoundError(error)) {
      return { status: "idle" };
    }
    throw error;
  }

  if (markerStats.size > MAX_RESET_INTENT_MARKER_BYTES) {
    const { quarantinedFileName, pendingTrashDirectoryNames } =
      await quarantineInvalidResetIntentMarker("oversized");
    return {
      status: "quarantined",
      reason:
        pendingTrashDirectoryNames.length > 0
          ? "with_pending_trash"
          : "oversized",
      quarantinedFileName,
    };
  }

  let rawMarker: string;
  try {
    rawMarker = await readFile(markerPath, "utf8");
  } catch (error) {
    if (isNodeFileSystemNotFoundError(error)) {
      return { status: "idle" };
    }
    throw error;
  }

  let intent: JobFinderResetIntent;
  try {
    intent = parseResetIntentMarker(rawMarker);
  } catch {
    const { quarantinedFileName, pendingTrashDirectoryNames } =
      await quarantineInvalidResetIntentMarker("malformed");
    return {
      status: "quarantined",
      reason:
        pendingTrashDirectoryNames.length > 0
          ? "with_pending_trash"
          : "malformed",
      quarantinedFileName,
    };
  }

  await moveResetIntentSourcesToTrash(intent);

  // Like the reset itself: the job store and the Assistant's store are
  // cleared before the marker goes. A failure keeps the marker.
  clearJobStoreOrHoldPause();
  await resetAssistantStoreWithJobs();

  await removeResetIntentMarker();
  await removeResetTrashDirectory(intent.token);
  lowerPauseAfterReset();

  return { status: "completed", token: intent.token };
}

/**
 * Clears the job store. It stays paused either way: a store that could not
 * be cleared keeps its queue, and a cleared one waits for the rest of the
 * reset to finish.
 */
function clearJobStoreOrHoldPause(): void {
  const store = getJobStore();
  try {
    resetJobStore(store);
  } catch (error) {
    try {
      createActivityControlStore(store).save(RESET_IN_PROGRESS_PAUSE);
    } catch {
      // The reset's own failure is the one the person is told about.
    }
    throw error;
  }
}

function recordStartupResetRecoveryOutcome(
  outcome: JobFinderResetRecoveryOutcome,
) {
  if (outcome.status === "completed") {
    recordStartupResetRecoveryFact({
      status: "completed",
      token: outcome.token,
      completedAt: new Date().toISOString(),
    });
    console.info(
      "[Desktop] An interrupted workspace reset was completed during startup.",
    );
    return;
  }

  if (outcome.status === "quarantined") {
    recordStartupResetRecoveryFact({
      status: "degraded",
      reason:
        outcome.reason === "malformed"
          ? "marker_quarantined_malformed"
          : outcome.reason === "oversized"
            ? "marker_quarantined_oversized"
            : "marker_quarantined_with_pending_trash",
      quarantinedFileName: outcome.quarantinedFileName,
    });
    return;
  }

  recordStartupResetRecoveryFact({ status: "idle" });
}

const BROWSER_CLEAR_TIMEOUT_MS = 15_000;

async function clearBrowserSession() {
  const session = getEmbeddedBrowser().getSession();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await session.clearStorageData();
        await session.clearCache();
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "The browser took too long to clear. Your workspace was not deleted. Restart Nestor and try again.",
              ),
            ),
          BROWSER_CLEAR_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Conversations and the Assistant's grants go with the job store. Grants
 * name job ids, and a cleared store numbers its jobs from 1 again, so a
 * grant left behind could cover a different job.
 */
async function resetAssistantStoreWithJobs(): Promise<void> {
  const { resetAssistantStore } =
    await import("../../assistant/assistant-service");
  await resetAssistantStore();
}

export async function resetJobFinderBrowser(): Promise<void> {
  const { getProfileService } = await import("../startup/runtime");
  await (
    await getProfileService()
  ).setActivityControl({ paused: true, reason: "Browser reset" });
  const { shutdownAssistantHost } =
    await import("../../assistant/assistant-service");
  await shutdownAssistantHost();
  const browser = getEmbeddedBrowser();
  await browser.close("requested");
  await clearBrowserSession();
  browser.clearSavedPasswords();
  // Restore/reset replaces the old browser state, including its person-close
  // latch. Activity stays globally paused until the person resumes it.
  browser.clearPersonPause();
}

/**
 * Deletes everything Job Finder keeps: its files, the job store and the
 * Assistant's history. Job Finder's runtime stops first so no late write
 * lands in the cleared store, and starts again once the reset is done.
 */
export async function resetJobFinderWorkspace(): Promise<void> {
  const { getProfileService, shutdownJobFinderRuntime, startJobFinderRuntime } =
    await import("../startup/runtime");
  // Stop all work before closing pages so late completions cannot
  // repopulate the store. A failed clear must never report success.
  const { shutdownAssistantHost } =
    await import("../../assistant/assistant-service");
  await shutdownAssistantHost();
  await discardJobSearch();
  await (
    await getProfileService()
  ).setActivityControl({
    paused: true,
    reason: "Resetting workspace",
  });
  const browser = getEmbeddedBrowser();
  await browser.close("requested");
  await clearBrowserSession();
  browser.clearSavedPasswords();
  // A resume import still reading would otherwise write its file and text
  // back into the cleared store. Stop it, and the runtime's own imports and
  // site checks, and wait for all of them first.
  const { stopDesktopResumeImports } = await import("../resume-import/import-resume");
  await stopDesktopResumeImports();
  await shutdownJobFinderRuntime();
  const intent = await beginJobFinderWorkspaceResetFileMoves();

  // Before the reset is marked done, so a failure leaves the marker for the
  // next start to finish both (see `getJobStore` and the recovery below).
  try {
    clearJobStoreOrHoldPause();
  } catch (error) {
    throw new Error(
      "Your files were removed, but your saved jobs and applications could not be cleared yet. Restart Nestor to finish the reset.",
      { cause: error },
    );
  }
  try {
    await resetAssistantStoreWithJobs();
  } catch (error) {
    throw new Error(
      "Workspace data was removed, but assistant history could not be cleared yet. Restart Nestor to finish the reset.",
      { cause: error },
    );
  }
  await completeJobFinderWorkspaceReset(intent);
  browser.clearPersonPause();
  // The very last step: every earlier failure leaves work paused.
  lowerPauseAfterReset();
  void startJobFinderRuntime().catch((error: unknown) => {
    console.warn("[Desktop] Job Finder did not start after the reset.", error);
  });
}

/**
 * Lowers the pause a reset held, once the whole reset has finished. Only the
 * callers that run a reset end to end call this.
 */
export function lowerPauseAfterReset(
  control: JobFinderActivityControl = {
    paused: false,
    pausedAt: null,
    reason: null,
  },
): void {
  createActivityControlStore(getJobStore()).save(control);
}

export { beginJobFinderWorkspaceResetFileMoves, JobFinderResetFileMoveError } from "./reset-file-moves";
export { sweepStaleJobFinderResetArtifacts } from "./reset-artifacts";
