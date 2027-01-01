import type {
  PromiseSnapshot,
  ResumeImportMeasuredStageOutcome,
  ResumeVisionBranchResult,
  ResumeVisionBranchResolution,
  ResumeVisionBranchDeferredResult,
} from "./resume-import-workflow-types";

export const RESUME_IMPORT_CANCELLED_MESSAGE =
  "Import stopped. Your file is saved; continue manually or try it again later.";

export function throwIfImportStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(RESUME_IMPORT_CANCELLED_MESSAGE);
}

export async function waitForImport<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  let stop!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    stop = () => reject(new Error(RESUME_IMPORT_CANCELLED_MESSAGE));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const result = await Promise.race([promise, cancelled]);
    throwIfImportStopped(signal);
    return result;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export function observePromise<T>(promise: Promise<T>): {
  promise: Promise<T>;
  getSnapshot: () => PromiseSnapshot<T>;
} {
  let snapshot: PromiseSnapshot<T> = { settled: false };
  const observedPromise = promise.then((value) => {
    snapshot = { settled: true, value };
    return value;
  });

  return {
    promise: observedPromise,
    getSnapshot: () => snapshot,
  };
}

function isTimeoutLikeMessage(message: string): boolean {
  return /timed out|timeout|aborted/i.test(message);
}

export function branchStatusForFailure(
  message: string,
): "failed" | "timed_out" {
  return isTimeoutLikeMessage(message) ? "timed_out" : "failed";
}

export function messageFromUnknownError(
  error: unknown,
  fallback: string,
): string {
  return error instanceof Error ? error.message : fallback;
}

function visionBranchDeferredMessage(): string {
  return "Visual scan is still running. Your text import is ready, and visual reconciliation will continue in the background.";
}

export function removeVisionDeferredWarnings(
  warnings: readonly string[],
): string[] {
  return warnings.filter(
    (warning) =>
      !/^Visual scan is still running(?: after text import completed;|\.)/.test(
        warning,
      ),
  );
}

export function getSharedMemoryWithoutBlockingCoreCompletion(
  observedSharedMemory: ReturnType<
    typeof observePromise<ResumeImportMeasuredStageOutcome>
  >,
): Promise<PromiseSnapshot<ResumeImportMeasuredStageOutcome>> {
  const current = observedSharedMemory.getSnapshot();
  if (current.settled) {
    return Promise.resolve(current);
  }

  let timer: NodeJS.Timeout | null = null;
  const nextTickPromise = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ settled: false });
    }, 0);
  });

  return Promise.race([
    observedSharedMemory.promise.then((value) => ({
      settled: true as const,
      value,
    })),
    nextTickPromise,
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

export function getVisionBranchWithoutBlockingTextCompletion(
  observedVisionBranch: ReturnType<
    typeof observePromise<ResumeVisionBranchResult>
  >,
): Promise<ResumeVisionBranchResolution> {
  let timer: NodeJS.Timeout | null = null;
  const nextTickPromise = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ settled: false });
    }, 0);
  });

  return Promise.race([
    observedVisionBranch.promise.then((value) => ({
      settled: true as const,
      value,
    })),
    nextTickPromise,
  ])
    .then((outcome) => {
      if (outcome.settled) {
        return outcome.value;
      }

      return {
        ok: false as const,
        deferred: true as const,
        message: visionBranchDeferredMessage(),
      };
    })
    .finally(() => {
      if (timer) {
        clearTimeout(timer);
      }
    });
}

export function isDeferredVisionBranch(
  visionBranch: ResumeVisionBranchResolution,
): visionBranch is ResumeVisionBranchDeferredResult {
  return !visionBranch.ok && "deferred" in visionBranch;
}
