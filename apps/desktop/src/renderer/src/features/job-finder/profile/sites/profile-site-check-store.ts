import type {
  ProfileSiteCheckOutcome,
  ProfileWorkflowResult,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import { describeFailure } from "../../shared/notices/describe-failure";
import { cacheWorkflowState } from "../workspace/use-profile-workflow-reader";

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

export function getSiteCheckStore(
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
