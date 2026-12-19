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

function cacheWorkflowState(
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

type ProfileWorkflowBridge = typeof window.nestor.profileWorkflow;

interface SiteCheckStoreSnapshot {
  bulkSiteCheck: BulkSiteCheckState | null;
  pendingSiteIds: ReadonlySet<string>;
  lastResult: ProfileWorkflowResult | null;
  lastSiteInstructions: readonly SourceInstructionArtifact[] | null;
  lastMessage: string | null;
}

/**
 * Bridge-scoped runner for bulk and single-site checks.
 *
 * `/job-finder/profile` unmounts whenever the user visits another screen
 * (Home, Find jobs, Shortlisted, Applications, Settings). Keeping the bulk
 * site-check loop and pending site state in component state cancelled the
 * batch and discarded its progress every time the user navigated away.
 * Scoping this store to `window.nestor.profileWorkflow` lets checks continue
 * uninterrupted across screen navigation while still isolating test bridges.
 */
class ProfileSiteCheckStore {
  bulkSiteCheck: BulkSiteCheckState | null = null;
  bulkRunning = false;
  bulkStopRequested = false;
  pendingSiteIds = new Set<string>();
  lastResult: ProfileWorkflowResult | null = null;
  lastSiteInstructions: readonly SourceInstructionArtifact[] | null = null;
  lastMessage: string | null = null;
  private readonly listeners = new Set<() => void>();

  snapshot(): SiteCheckStoreSnapshot {
    return {
      bulkSiteCheck: this.bulkSiteCheck,
      pendingSiteIds: new Set(this.pendingSiteIds),
      lastResult: this.lastResult,
      lastSiteInstructions: this.lastSiteInstructions,
      lastMessage: this.lastMessage,
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  stopBulk(bridge: ProfileWorkflowBridge): void {
    if (!this.bulkRunning || this.bulkStopRequested) return;
    this.bulkStopRequested = true;
    bridge.cancelSiteCheck();
    if (this.bulkSiteCheck?.running) {
      this.bulkSiteCheck = { ...this.bulkSiteCheck, stopping: true };
      this.emit();
    }
  }

  async runBulk(
    bridge: ProfileWorkflowBridge,
    targets: readonly BulkSiteCheckTarget[],
  ): Promise<void> {
    if (this.bulkRunning) return;
    if (targets.length === 0) {
      this.lastMessage = "All enabled sites already have validated guidance.";
      this.emit();
      return;
    }
    this.bulkRunning = true;
    this.bulkStopRequested = false;
    let completed = 0;
    const counts: Record<ProfileSiteCheckOutcome, number> = {
      validated: 0,
      draft: 0,
      blocked: 0,
      failed: 0,
      skipped: 0,
    };
    const results: BulkSiteCheckResult[] = [];
    this.lastMessage = null;
    this.bulkSiteCheck = {
      running: true,
      stopping: false,
      total: targets.length,
      completed: 0,
      currentLabel: targets[0]!.label,
      currentMessage: "Starting site check…",
      counts: { ...counts },
      stopped: false,
      results: [],
    };
    this.emit();
    try {
      for (const target of targets) {
        if (this.bulkStopRequested) break;
        this.pendingSiteIds.add(target.id);
        this.bulkSiteCheck = {
          running: true,
          stopping: this.bulkStopRequested,
          total: targets.length,
          completed,
          currentLabel: target.label,
          currentMessage: "Checking site…",
          counts: { ...counts },
          stopped: false,
          results: [...results],
        };
        this.emit();
        try {
          const result = await bridge.checkSite(target.id, (progress) => {
            if (this.bulkSiteCheck?.running) {
              this.bulkSiteCheck = {
                ...this.bulkSiteCheck,
                currentMessage: progress.message,
              };
              this.emit();
            }
          });
          cacheWorkflowState(bridge, result.state);
          this.lastResult = result;
          if (result.siteInstructions) {
            this.lastSiteInstructions = result.siteInstructions;
          }
          counts[result.outcome]++;
          results.push({
            ...target,
            outcome: result.outcome,
            message: result.message,
          });
        } catch (reason: unknown) {
          if (this.bulkStopRequested) {
            counts.skipped++;
            results.push({
              ...target,
              outcome: "skipped",
              message: "Stopped before finishing.",
            });
          } else {
            const detail = describeFailure(reason, {
              action: `check ${target.label}`,
            }).userMessage;
            results.push({ ...target, outcome: "failed", message: detail });
            counts.failed++;
          }
        } finally {
          completed += 1;
          this.pendingSiteIds.delete(target.id);
          this.emit();
        }
      }
      const stopped = this.bulkStopRequested;
      counts.skipped += Math.max(0, targets.length - completed);
      this.bulkSiteCheck = {
        running: false,
        stopping: false,
        total: targets.length,
        completed,
        currentLabel: null,
        currentMessage: null,
        counts: { ...counts },
        stopped,
        results: [...results],
      };
      this.emit();
      void bridge
        .run({ type: "list_site_instructions" })
        .then((result) => {
          cacheWorkflowState(bridge, result.state);
          this.lastResult = result;
          if (result.siteInstructions) {
            this.lastSiteInstructions = result.siteInstructions;
          }
          this.emit();
        })
        .catch(() => undefined);
    } finally {
      this.bulkRunning = false;
      this.emit();
    }
  }

  async runSingleSite(
    bridge: ProfileWorkflowBridge,
    targetId: string,
  ): Promise<ProfileWorkflowResult | null> {
    this.pendingSiteIds.add(targetId);
    this.emit();
    try {
      const result = await bridge.checkSite(targetId, (progress) => {
        this.lastMessage = progress.message;
        this.emit();
      });
      cacheWorkflowState(bridge, result.state);
      this.lastResult = result;
      if (result.siteInstructions) {
        this.lastSiteInstructions = result.siteInstructions;
      }
      this.lastMessage = result.message;
      this.emit();
      return result;
    } catch (reason: unknown) {
      this.lastMessage = describeFailure(reason, {
        action: "check this site",
      }).userMessage;
      this.emit();
      return null;
    } finally {
      this.pendingSiteIds.delete(targetId);
      this.emit();
    }
  }
}

const siteCheckStoreByBridge = new WeakMap<object, ProfileSiteCheckStore>();

function getSiteCheckStore(
  workflowBridge: ProfileWorkflowBridge | undefined,
): ProfileSiteCheckStore | null {
  if (!workflowBridge) return null;
  let store = siteCheckStoreByBridge.get(workflowBridge);
  if (!store) {
    store = new ProfileSiteCheckStore();
    siteCheckStoreByBridge.set(workflowBridge, store);
  }
  return store;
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
  const initialSiteCheckStore = getSiteCheckStore(window.nestor?.profileWorkflow);
  const [siteInstructions, setSiteInstructions] = useState<
    readonly SourceInstructionArtifact[]
  >(() => initialSiteCheckStore?.lastSiteInstructions ?? []);
  const [bulkSiteCheck, setBulkSiteCheck] = useState<BulkSiteCheckState | null>(
    () => initialSiteCheckStore?.bulkSiteCheck ?? null,
  );
  const [pendingSiteIds, setPendingSiteIds] = useState<ReadonlySet<string>>(
    () => new Set(initialSiteCheckStore?.pendingSiteIds),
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

  useEffect(() => {
    const store = getSiteCheckStore(window.nestor?.profileWorkflow);
    if (!store) return undefined;
    let lastSeenResult = store.lastResult;
    let lastSeenMessage = store.lastMessage;
    const sync = () => {
      if (!live.current) return;
      const snap = store.snapshot();
      setBulkSiteCheck(snap.bulkSiteCheck);
      setPendingSiteIds(snap.pendingSiteIds);
      if (snap.lastSiteInstructions) {
        setSiteInstructions(snap.lastSiteInstructions);
      }
      if (snap.lastResult && snap.lastResult !== lastSeenResult) {
        lastSeenResult = snap.lastResult;
        reads.current++;
        apply(snap.lastResult);
      }
      if (snap.lastMessage !== lastSeenMessage) {
        lastSeenMessage = snap.lastMessage;
        setMessage(snap.lastMessage);
      }
    };
    sync();
    return store.subscribe(sync);
  }, [apply]);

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
    const bridge = window.nestor?.profileWorkflow;
    const store = getSiteCheckStore(bridge);
    if (!bridge || !store) return;
    store.stopBulk(bridge);
  }, []);

  const checkEnabledSites = useCallback(
    async (targets: readonly BulkSiteCheckTarget[]) => {
      const bridge = window.nestor?.profileWorkflow;
      const store = getSiteCheckStore(bridge);
      if (!bridge || !store) return;
      await store.runBulk(bridge, targets);
      if (live.current) {
        void refresh();
      }
    },
    [refresh],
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
    isPending: (key: PendingKey) =>
      pending.has(key) ||
      (key.startsWith("site:") && pendingSiteIds.has(key.slice("site:".length))),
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
    checkSite: async (targetId: string) => {
      const bridge = window.nestor?.profileWorkflow;
      const store = getSiteCheckStore(bridge);
      if (!bridge || !store) return null;
      const result = await store.runSingleSite(bridge, targetId);
      if (live.current) {
        void refresh();
      }
      return result;
    },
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
