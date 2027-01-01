import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ProfileWorkflowResult,
  ProfileWorkflowState,
} from "@nestor/contracts";
import { describeFailure } from "../../shared/notices/describe-failure";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { SourceInstructionArtifact } from "@nestor/contracts";

interface ProfileWorkflowCacheEntry {
  state: ProfileWorkflowState;
  stateJson: string;
}

// Scoped to the active `profileWorkflow` bridge so tests never leak cache.
const workflowCacheByBridge = new WeakMap<object, ProfileWorkflowCacheEntry>();

export function cacheWorkflowState(
  workflowBridge: object | undefined,
  next: ProfileWorkflowState,
): ProfileWorkflowState {
  if (!workflowBridge) return next;
  const stateJson = JSON.stringify(next);
  const prev = workflowCacheByBridge.get(workflowBridge);
  const resolved = prev && prev.stateJson === stateJson ? prev.state : next;
  workflowCacheByBridge.set(workflowBridge, { state: resolved, stateJson });
  return resolved;
}

function readCachedWorkflowState(): ProfileWorkflowState | null {
  const workflowBridge = window.nestor?.profileWorkflow;
  return workflowBridge
    ? (workflowCacheByBridge.get(workflowBridge)?.state ?? null)
    : null;
}

export function useProfileWorkflowReader(
  resume: {
    importWaiting: RefObject<boolean>;
    importInFlight: RefObject<boolean>;
    deferredRefresh: RefObject<boolean>;
  },
  setSiteInstructions: Dispatch<
    SetStateAction<readonly SourceInstructionArtifact[]>
  >,
) {
  const [state, setState] = useState<ProfileWorkflowState | null>(() =>
    readCachedWorkflowState(),
  );
  const [error, setError] = useState<string | null>(null);

  const { importWaiting, importInFlight, deferredRefresh } = resume;
  const live = useRef(true);
  const reads = useRef(0);

  const apply = useCallback((result: ProfileWorkflowResult) => {
    const workflowBridge = window.nestor?.profileWorkflow;
    const nextState = cacheWorkflowState(workflowBridge, result.state);
    if (!live.current) return;
    setState((existing) => (existing === nextState ? existing : nextState));
    if (result.siteInstructions) setSiteInstructions(result.siteInstructions);
  }, []);

  const readOnce = useCallback(async () => {
    const read = ++reads.current;
    try {
      const result = await window.nestor.profileWorkflow.run({ type: "read" });
      if (read === reads.current) apply(result);
      if (live.current) setError(null);
    } catch (reason: unknown) {
      if (live.current && read === reads.current)
        setError(
          describeFailure(reason, { action: "load your setup" }).userMessage,
        );
    }
  }, [apply]);

  // One read at a time: changes that arrive while a read runs are covered by
  // a single read after it, however many there were, so an import's burst of
  // notifications costs two reads rather than one each.
  const reading = useRef<Promise<void> | null>(null);
  const readAgain = useRef(false);
  const refresh = useCallback((): Promise<void> => {
    if (reading.current) {
      readAgain.current = true;
      return reading.current;
    }
    reading.current = (async () => {
      do {
        readAgain.current = false;
        await readOnce();
      } while (readAgain.current && live.current);
      reading.current = null;
    })();
    return reading.current;
  }, [readOnce]);

  useEffect(() => {
    live.current = true;
    void refresh();
    const off = window.nestor.jobs.onChange((change) => {
      if (change.cause === "profile" || change.cause === "profile_activity") {
        if (importInFlight.current) {
          deferredRefresh.current = true;
          return;
        }
        void refresh();
      }
    });
    return () => {
      live.current = false;
      reads.current++;
      off();
      // Leaving while the file picker is open cancels it, so the next import
      // isn't refused as already running. An import already reading goes on,
      // and any active bulk or single-site check continues in the
      // bridge-scoped store until finished or explicitly stopped.
      if (importWaiting.current)
        window.nestor.profileWorkflow.cancelImportResume();
    };
  }, [refresh]);

  return { state, error, live, reads, apply, refresh, readAgain };
}

export type WorkflowReader = ReturnType<typeof useProfileWorkflowReader>;
