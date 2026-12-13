import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EditableSourceInstructionArtifact,
  ProfileSiteCheckOutcome,
  ProfileSetupReviewActionOptions,
  ProfileSetupState,
  ProfileWorkflowCommand,
  ProfileWorkflowResult,
  ProfileWorkflowState,
  ResumeImportProgressEvent,
  ResumeTimelineRepairAction,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import { describeFailure } from "@renderer/features/job-finder/lib/describe-failure";

type PendingKey =
  | "import"
  | "analyze"
  | "setup"
  | `review:${string}`
  | `site:${string}`
  | `instruction:${string}`;

export interface BulkSiteCheckTarget {
  id: string;
  label: string;
}

interface BulkSiteCheckResult extends BulkSiteCheckTarget {
  outcome: ProfileSiteCheckOutcome;
  message: string | null;
}

export interface BulkSiteCheckState {
  running: boolean;
  stopping: boolean;
  total: number;
  completed: number;
  currentLabel: string | null;
  currentMessage: string | null;
  counts: Readonly<Record<ProfileSiteCheckOutcome, number>>;
  stopped: boolean;
  results: readonly BulkSiteCheckResult[];
}

export function describeBulkSiteCheck(check: BulkSiteCheckState): string {
  const count = check.counts;
  const checked = check.total - count.skipped;
  const progress = check.stopped
    ? `Stopped. ${checked} of ${check.total} ${check.total === 1 ? "site" : "sites"} checked.`
    : `Checked ${checked} ${checked === 1 ? "site" : "sites"}.`;
  return `${progress} ${count.validated} validated · ${count.draft} draft only · ${count.blocked} blocked · ${count.failed} failed · ${count.skipped} skipped`;
}

const REVIEW_ACTION_MESSAGES = {
  confirm: "Imported suggestion confirmed.",
  dismiss: "Review item dismissed for now.",
  clear_value: "Current value cleared and the review item was resolved.",
} as const;

interface ProfileWorkflowCacheEntry {
  state: ProfileWorkflowState;
  stateJson: string;
}

// Scoped to the active `profileWorkflow` bridge so tests never leak cache.
const workflowCacheByBridge = new WeakMap<object, ProfileWorkflowCacheEntry>();

function readCachedWorkflowState(): ProfileWorkflowState | null {
  const workflowBridge = window.nestor?.profileWorkflow;
  return workflowBridge
    ? (workflowCacheByBridge.get(workflowBridge)?.state ?? null)
    : null;
}

/**
 * Guided setup, resume import and site checks for Profile and setup. Reads
 * the small setup and import state from the store, follows later changes,
 * and reports each step's outcome as one sentence.
 */
export function useProfileWorkflow(
  options: { siteInstructions?: boolean } = {},
) {
  const [state, setState] = useState<ProfileWorkflowState | null>(() =>
    readCachedWorkflowState(),
  );
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<PendingKey>>(new Set());
  const [importProgress, setImportProgress] =
    useState<ResumeImportProgressEvent | null>(null);
  const [siteInstructions, setSiteInstructions] = useState<
    readonly SourceInstructionArtifact[]
  >([]);
  const [bulkSiteCheck, setBulkSiteCheck] = useState<BulkSiteCheckState | null>(
    null,
  );
  const live = useRef(true);
  const reads = useRef(0);
  // An import waiting on its file picker, with no progress yet.
  const importWaiting = useRef(false);
  // Defer onChange workflow reads while our own foreground import/refresh runs:
  // a `read` command calls `refreshProfileSetup()` in main, which rewrites
  // `profile_setup_reviews` and bumps `profile_revision` mid-import.
  const importInFlight = useRef(false);
  const deferredRefresh = useRef(false);
  const bulkRunning = useRef(false);
  const bulkStopRequested = useRef(false);

  const apply = useCallback((result: ProfileWorkflowResult) => {
    const workflowBridge = window.nestor?.profileWorkflow;
    let nextState = result.state;
    if (workflowBridge) {
      const stateJson = JSON.stringify(result.state);
      const prev = workflowCacheByBridge.get(workflowBridge);
      nextState =
        prev && prev.stateJson === stateJson ? prev.state : result.state;
      workflowCacheByBridge.set(workflowBridge, { state: nextState, stateJson });
    }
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
      bulkStopRequested.current = true;
      reads.current++;
      off();
      // Leaving while the file picker is open cancels it, so the next import
      // isn't refused as already running. An import already reading goes on.
      if (importWaiting.current)
        window.nestor.profileWorkflow.cancelImportResume();
    };
  }, [refresh]);

  const wantsInstructions = options.siteInstructions === true;
  useEffect(() => {
    if (!wantsInstructions) return;
    void window.nestor.profileWorkflow
      .run({ type: "list_site_instructions" })
      .then(apply, () => undefined);
  }, [apply, wantsInstructions]);

  /** Runs one step; resolves to its result, or null when it failed. */
  const run = useCallback(
    async (
      key: PendingKey,
      step: () => Promise<ProfileWorkflowResult>,
      describe: {
        action: string;
        done?: (result: ProfileWorkflowResult) => string | null;
        onSuccess?: (result: ProfileWorkflowResult) => void;
        onError?: (userMessage: string) => void;
      },
    ): Promise<ProfileWorkflowResult | null> => {
      setPending((current) => new Set(current).add(key));
      try {
        const result = await step();
        // The step's answer is newer than any read started before it ended:
        // those are dropped, and one read after it catches later changes.
        reads.current++;
        apply(result);
        void refresh();
        if (live.current) {
          describe.onSuccess?.(result);
          setMessage(describe.done ? describe.done(result) : result.message);
        }
        return result;
      } catch (reason: unknown) {
        if (live.current) {
          const userMessage = describeFailure(reason, {
            action: describe.action,
          }).userMessage;
          describe.onError?.(userMessage);
          setMessage(userMessage);
        }
        return null;
      } finally {
        if (live.current)
          setPending((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
      }
    },
    [apply, refresh],
  );

  const stopBulkSiteCheck = useCallback(() => {
    if (!bulkRunning.current || bulkStopRequested.current) return;
    bulkStopRequested.current = true;
    window.nestor.profileWorkflow.cancelSiteCheck();
    setBulkSiteCheck((current) =>
      current && current.running ? { ...current, stopping: true } : current,
    );
  }, []);

  const checkEnabledSites = useCallback(
    async (targets: readonly BulkSiteCheckTarget[]) => {
      if (bulkRunning.current) return;
      if (targets.length === 0) {
        if (live.current)
          setMessage("All enabled sites already have validated guidance.");
        return;
      }
      bulkRunning.current = true;
      bulkStopRequested.current = false;
      let completed = 0;
      const counts = {
        validated: 0,
        draft: 0,
        blocked: 0,
        failed: 0,
        skipped: 0,
      };
      const results: BulkSiteCheckResult[] = [];
      if (live.current) {
        setMessage(null);
        setBulkSiteCheck({
          running: true,
          stopping: false,
          total: targets.length,
          completed: 0,
          currentLabel: targets[0]!.label,
          currentMessage: "Starting site check…",
          counts: { ...counts },
          stopped: false,
          results: [],
        });
      }
      try {
        for (const target of targets) {
          if (bulkStopRequested.current || !live.current) break;
          const pendingKey: PendingKey = `site:${target.id}`;
          setPending((current) => new Set(current).add(pendingKey));
          if (live.current) {
            setBulkSiteCheck({
              running: true,
              stopping: bulkStopRequested.current,
              total: targets.length,
              completed,
              currentLabel: target.label,
              currentMessage: "Checking site…",
              counts: { ...counts },
              stopped: false,
              results: [...results],
            });
          }
          try {
            const result = await window.nestor.profileWorkflow.checkSite(
              target.id,
              (progress) => {
                if (!live.current) return;
                setBulkSiteCheck((current) =>
                  current && current.running
                    ? { ...current, currentMessage: progress.message }
                    : current,
                );
              },
            );
            reads.current++;
            apply(result);
            counts[result.outcome]++;
            results.push({
              ...target,
              outcome: result.outcome,
              message: result.message,
            });
          } catch (reason: unknown) {
            const detail = describeFailure(reason, {
              action: `check ${target.label}`,
            }).userMessage;
            results.push({ ...target, outcome: "failed", message: detail });
            counts.failed++;
          } finally {
            completed += 1;
            if (live.current) {
              setPending((current) => {
                const next = new Set(current);
                next.delete(pendingKey);
                return next;
              });
            }
          }
        }
        const stopped = bulkStopRequested.current;
        if (live.current) {
          counts.skipped += targets.length - completed;
          const summary: BulkSiteCheckState = {
            running: false,
            stopping: false,
            total: targets.length,
            completed,
            currentLabel: null,
            currentMessage: null,
            counts,
            stopped,
            results,
          };
          setBulkSiteCheck(summary);
        }
        void refresh();
        void window.nestor.profileWorkflow
          .run({ type: "list_site_instructions" })
          .then(apply, () => undefined);
      } finally {
        bulkRunning.current = false;
      }
    },
    [apply, refresh],
  );

  const command = (input: ProfileWorkflowCommand) => () =>
    window.nestor.profileWorkflow.run(input);

  const clearImportError = useCallback(() => setImportError(null), []);

  return {
    state,
    error,
    message,
    setMessage,
    importError,
    clearImportError,
    importProgress,
    siteInstructions,
    bulkSiteCheck,
    checkEnabledSites,
    stopBulkSiteCheck,
    refresh,
    isPending: (key: PendingKey) => pending.has(key),
    importResume: (importOptions?: {
      retryInterrupted?: boolean;
      droppedFile?: File;
    }) =>
      run(
        "import",
        async () => {
          setImportProgress(null);
          setImportError(null);
          importWaiting.current = importOptions?.retryInterrupted !== true;
          importInFlight.current = true;
          deferredRefresh.current = false;
          readAgain.current = false;
          try {
            return await window.nestor.profileWorkflow.importResume(
              (progress) => {
                importWaiting.current = false;
                if (live.current) setImportProgress(progress);
              },
              importOptions,
            );
          } catch (reason) {
            if (deferredRefresh.current && live.current) {
              deferredRefresh.current = false;
              void refresh();
            }
            throw reason;
          } finally {
            importWaiting.current = false;
            importInFlight.current = false;
            deferredRefresh.current = false;
            if (live.current) setImportProgress(null);
          }
        },
        {
          action: "import your resume",
          onSuccess: () => setImportError(null),
          onError: (userMessage) => setImportError(userMessage),
        },
      ),
    cancelImportResume: (stopProcessing?: boolean) =>
      window.nestor.profileWorkflow.cancelImportResume(stopProcessing),
    analyzeResume: () =>
      run(
        "analyze",
        async () => {
          setImportError(null);
          importInFlight.current = true;
          deferredRefresh.current = false;
          readAgain.current = false;
          try {
            return await window.nestor.profileWorkflow.run({
              type: "analyze_resume",
            });
          } catch (reason) {
            if (deferredRefresh.current && live.current) {
              deferredRefresh.current = false;
              void refresh();
            }
            throw reason;
          } finally {
            importInFlight.current = false;
            deferredRefresh.current = false;
          }
        },
        {
          action: "read your resume again",
          onSuccess: () => setImportError(null),
          onError: (userMessage) => setImportError(userMessage),
        },
      ),
    applyReviewAction: (
      reviewItemId: string,
      action: "confirm" | "dismiss" | "clear_value",
      actionOptions?: ProfileSetupReviewActionOptions,
    ) =>
      run(
        `review:${reviewItemId}`,
        command({
          type: "apply_review_action",
          input: {
            reviewItemId,
            action,
            ...(actionOptions ? { options: actionOptions } : {}),
          },
        }),
        {
          action: "update this suggestion",
          done: () =>
            action === "confirm" && actionOptions?.selectedConflictChoiceId
              ? "Imported comparison choice confirmed."
              : REVIEW_ACTION_MESSAGES[action],
        },
      ),
    applyTimelineRepair: async (
      runId: string,
      proposalId: string,
      action: ResumeTimelineRepairAction,
    ) => {
      await run(
        "setup",
        command({
          type: "apply_timeline_repair",
          input: { runId, proposalId, action },
        }),
        { action: "update your work history dates" },
      );
    },
    saveSetupState: (setupState: ProfileSetupState) =>
      run("setup", command({ type: "save_setup_state", state: setupState }), {
        action: "save your setup progress",
      }),
    checkSite: (targetId: string) =>
      run(
        `site:${targetId}`,
        () =>
          window.nestor.profileWorkflow.checkSite(targetId, (progress) => {
            if (live.current) setMessage(progress.message);
          }),
        { action: "check this site" },
      ),
    saveSiteInstructions: (
      targetId: string,
      artifact: EditableSourceInstructionArtifact,
    ) =>
      run(
        `instruction:${targetId}`,
        command({
          type: "save_site_instructions",
          input: { targetId, artifact },
        }),
        { action: "save this guidance", done: () => "Saved guidance updated." },
      ),
  };
}

export type ProfileWorkflow = ReturnType<typeof useProfileWorkflow>;
