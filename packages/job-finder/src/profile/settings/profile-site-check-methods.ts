import {
  JobFinderActivityControlSchema,
  SetJobFinderActivityControlInputSchema,
  type JobFinderActivityControl,
  type SetJobFinderActivityControlInput,
  type SourceDebugProgressEvent,
  type SourceDebugRunRecord,
} from "@nestor/contracts";

import type { ProfileContext } from "../../shared/profile-context";

import { createWorkspaceSourceDebugStoreMethods } from "../../job-sites/debugging/workspace-source-debug-store-methods";
import { runSourceDebugWorkflow } from "../../job-sites/debugging/workspace-source-debug-workflow";

import type { ProfileServiceOptions } from "../profile-service-options";

export function createProfileSiteCheckMethods(
  ctx: ProfileContext,
  options: ProfileServiceOptions,
  importStop: AbortController,
) {
  const {
    repository,
    activeSourceDebugAbortControllerRef,
    activeSourceDebugPromiseRef,
  } = ctx;
  /**
   * A person starting browser work. It refuses while work is paused: only an
   * explicit Resume, or the last step of a finished reset, lowers a pause.
   */
  async function requireActivityEnabled(): Promise<void> {
    if ((await repository.getActivityControl()).paused)
      throw new Error("Background work is paused. Resume it, then try again.");
    await options.onExplicitUserStart?.();
  }

  const sourceDebugStore = createWorkspaceSourceDebugStoreMethods(ctx);

  function runSourceCheck(
    targetId: string,
    signal: AbortSignal | undefined,
    reviewInstructionId: string | null,
    onProgress?: (event: SourceDebugProgressEvent) => void,
  ): Promise<SourceDebugRunRecord> {
    if (importStop.signal.aborted)
      return Promise.reject(new Error("Job Finder is closing."));
    if (activeSourceDebugAbortControllerRef.current)
      return Promise.reject(
        new Error(
          "A source-debug run is already in progress. Cancel it before starting another run.",
        ),
      );

    // Own the check from admission through its last write, including setup.
    const controller = new AbortController();
    activeSourceDebugAbortControllerRef.current = controller;
    const executionSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const promise = requireActivityEnabled()
      .then(() =>
        runSourceDebugWorkflow(
          ctx,
          targetId,
          executionSignal,
          reviewInstructionId,
          onProgress,
        ),
      )
      .then((run) => {
        if (run.state === "paused_manual")
          options.sourceAccess?.request(
            Number(targetId),
            run.manualPrerequisiteSummary ??
              "Sign in to this site in the browser, then check it again.",
          );
        else if (run.state === "completed")
          options.sourceAccess?.complete(Number(targetId));
        return run;
      })
      .finally(() => {
        ctx.activeSourceDebugExecutionIdRef.current = null;
        activeSourceDebugAbortControllerRef.current = null;
        activeSourceDebugPromiseRef.current = null;
      });
    activeSourceDebugPromiseRef.current = promise;
    return promise;
  }

  return {
    /**
     * Pauses or resumes background work. Pausing (unless it lets the current
     * job finish) stops a running site check at once.
     */
    async setActivityControl(
      this: void,
      input: SetJobFinderActivityControlInput,
    ): Promise<JobFinderActivityControl> {
      const parsed = SetJobFinderActivityControlInputSchema.parse(input);
      const control = JobFinderActivityControlSchema.parse({
        paused: parsed.paused,
        pausedAt: parsed.paused ? new Date().toISOString() : null,
        reason: parsed.paused ? (parsed.reason ?? null) : null,
        ...(parsed.paused && parsed.pauseBehavior
          ? { pauseBehavior: parsed.pauseBehavior }
          : {}),
      });
      await repository.saveActivityControl(control);
      options.onActivityControlChanged?.(control);
      if (parsed.paused && parsed.pauseBehavior !== "finish_current") {
        activeSourceDebugAbortControllerRef.current?.abort();
        await Promise.allSettled([activeSourceDebugPromiseRef.current]);
      }
      return control;
    },

    /** Checks how to read one job site and saves what it learned. */
    runSourceDebug: (
      targetId: string,
      signal?: AbortSignal,
      onProgress?: (event: SourceDebugProgressEvent) => void,
    ) => runSourceCheck(targetId, signal, null, onProgress),
    verifySourceInstructions: (
      targetId: string,
      instructionId: string,
      signal?: AbortSignal,
      onProgress?: (event: SourceDebugProgressEvent) => void,
    ) => runSourceCheck(targetId, signal, instructionId, onProgress),
    async cancelSourceDebug(this: void, runId: string): Promise<void> {
      if (
        ctx.activeSourceDebugExecutionIdRef.current !== runId ||
        !activeSourceDebugAbortControllerRef.current
      )
        return;
      activeSourceDebugAbortControllerRef.current.abort();
      await Promise.allSettled([activeSourceDebugPromiseRef.current]);
    },
    // Site check runs and the guidance they saved.
    ...sourceDebugStore,
  };
}
