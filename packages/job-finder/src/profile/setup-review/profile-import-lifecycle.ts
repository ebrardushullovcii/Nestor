import { RESUME_IMPORT_AI_UNAVAILABLE } from "@nestor/contracts";

import { APP_AI_ACCESS } from "../../shared/ai-access-watch";
import type { ProfileContext } from "../../shared/profile-context";

import type { ProfileServiceOptions } from "../profile-service-options";

export function createProfileImportLifecycle(
  ctx: ProfileContext,
  options: ProfileServiceOptions,
) {
  const {
    repository,
    activeSourceDebugAbortControllerRef,
    activeSourceDebugPromiseRef,
  } = ctx;
  // Stopping (app quit, Reset everything) cancels every import and waits for
  // it, so nothing an import was still reading lands in a cleared store.
  const importStop = new AbortController();
  const importsInFlight = new Set<Promise<unknown>>();
  function trackImport<T>(
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (importStop.signal.aborted)
      return Promise.reject(new Error("Job Finder is closing."));
    const promise = work(
      signal ? AbortSignal.any([signal, importStop.signal]) : importStop.signal,
    );
    importsInFlight.add(promise);
    void promise
      .finally(() => importsInFlight.delete(promise))
      .catch(() => undefined);
    return promise;
  }

  // A resume read the AI account refused waits on the account, as refused
  // searches and resume writing do: it reads the missing sections again by
  // itself once a call goes through, or when the person checks again from
  // Needs you. Before this, a new person's import was the one piece of work
  // nothing picked up, and "check now" said nothing was waiting.
  const access = options.aiAccess ?? APP_AI_ACCESS;
  // Re-reading a saved document and imports started by the assistant skip the
  // desktop file picker. Both must leave a working profile intact without AI.
  function requireResumeReader(): void {
    if (!options.aiClient.getStatus("writing").ready) {
      throw new Error(RESUME_IMPORT_AI_UNAVAILABLE);
    }
  }
  let stopWaitingOnAccess: (() => void) | null = null;
  function stopWaitingForAccess(): void {
    stopWaitingOnAccess?.();
    stopWaitingOnAccess = null;
  }
  async function waitForAccessIfRefused(
    readAgain: () => Promise<void>,
  ): Promise<void> {
    if (access.status() !== "blocked" || importStop.signal.aborted) return;
    const [run, profile] = await Promise.all([
      repository.getLatestResumeImportRun(),
      repository.getProfile(),
    ]);
    if (!run || !profile.baseResume.textContent) return;
    const unread =
      run.status === "failed"
        ? run.failureKind === "ai_unavailable"
        : (run.timing?.textStages ?? []).some(
            (stage) => stage.status !== "completed",
          );
    if (!unread) return;
    stopWaitingForAccess();
    const start = (): boolean => {
      if (
        importStop.signal.aborted ||
        !options.aiClient.getStatus("writing").ready
      )
        return false;
      stopWaitingForAccess();
      void readAgain().catch((error: unknown) => {
        console.warn("[JobFinder] Reading the resume again failed.", error);
      });
      return true;
    };
    const stopHearing = access.onChange((status) => {
      if (status === "available") start();
    });
    const stopChecking = access.onRecheck(start, ["writing"]);
    stopWaitingOnAccess = () => {
      stopHearing();
      stopChecking();
    };
  }

  const methods = {
    /**
     * Stops a running site check and every resume import, late branches
     * included, and waits until none of them can write again. For app
     * shutdown and Reset everything; the service takes no imports after.
     */
    async stop(this: void): Promise<void> {
      activeSourceDebugAbortControllerRef.current?.abort();
      importStop.abort();
      stopWaitingForAccess();
      await Promise.allSettled([
        activeSourceDebugPromiseRef.current,
        ...importsInFlight,
        ...ctx.backgroundWork,
      ]);
    },
  };
  return {
    importStop,
    trackImport,
    requireResumeReader,
    stopWaitingForAccess,
    waitForAccessIfRefused,
    methods,
  };
}
