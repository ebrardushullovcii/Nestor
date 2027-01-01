import { hashArguments } from "../session-state/session-operation-identity";
import { type RunWatch, type SessionHostContext } from "../session-state/session-host-state";
import {
  type AssistantActivity,
  type AssistantRunRef,
} from "@nestor/contracts";
import { readRunStatus } from "./run-watch";

/** How long a resumed run may look ended before its end is believed. */
const RESUME_GRACE_MS = 30_000;

export function runWatchKey(
  conversationId: string,
  run: Pick<AssistantRunRef, "kind" | "id">,
): string {
  const kind = run.kind === "apply_run" ? "application" : run.kind;
  return `${conversationId}:${kind}:${run.id}`;
}

export const sessionRunWatches = {
  // ---------------------------------------------------------------------------
  // Background runs: continue the conversation when they end
  // ---------------------------------------------------------------------------
  async watch(input: {
    conversationId: string;
    run: AssistantRunRef;
    note: string;
    sourceMessageId: string | null;
    turnId: string;
    resumed?: boolean;
    /** The chat only follows this run; see `AssistantTurnSession.watchRun`. */
    follow?: boolean;
  }): Promise<void> {
    const key = runWatchKey(input.conversationId, input.run);
    const existing = this.watches.get(key);
    if (
      existing &&
      (input.run.kind === "apply_queue" || input.run.kind === "apply_batch")
    ) {
      // The same saved job list grew within a turn (one resume written after
      // another): one watch and one report cover them all. Its result set
      // already holds the merged list for a restart.
      existing.run = {
        ...existing.run,
        jobIds: [...new Set([...existing.run.jobIds, ...input.run.jobIds])],
      };
      return;
    }
    if (existing && input.run.kind === "apply_run") {
      // Answering Needs you follows the original application, even when its
      // tool names the watch differently. Keep its operation and source.
      existing.run = {
        ...existing.run,
        jobIds: [...new Set([...existing.run.jobIds, ...input.run.jobIds])],
      };
      if (input.follow) {
        // The caller just read this run as pending or under way, so its next
        // end is news, even if it repeats a step reported before.
        existing.seenWorking = true;
      } else if (input.resumed) {
        existing.resumedAt = Date.now();
        existing.seenWorking = false;
      }
      if (!input.follow && !existing.owned) {
        // The chat now started work on a run it only followed: Stop cancels it.
        existing.owned = true;
        await this.saveWatchRun(existing);
      }
      return;
    }
    const operationId = this.createId("assistant_run_watch");
    const startedAt = this.now();
    await this.repository.upsertOperation({
      id: operationId,
      conversationId: input.conversationId,
      turnId: input.turnId,
      toolName: "watch_run",
      argumentsHash: hashArguments(`${input.run.kind}:${input.run.id}`),
      status: "started",
      resultSummary: input.note.slice(0, 2_000),
      receiptId: input.sourceMessageId,
      run: {
        kind: input.run.kind,
        id: input.run.id,
        ...(input.follow ? { followOnly: true as const } : {}),
        reportedHandoff: null,
      },
      startedAt,
      endedAt: null,
    });
    this.watches.set(key, {
      conversationId: input.conversationId,
      run: input.run,
      note: input.note,
      operationId,
      sourceMessageId: input.sourceMessageId,
      startedAt,
      owned: !input.follow,
      emittedMilestones: new Set(),
      // A followed run was just read as pending or under way: its first end
      // is the result, reported on the next check with no grace period.
      ...(input.follow
        ? {}
        : input.resumed
          ? { resumedAt: Date.now(), seenWorking: false }
          : {}),
    });
    this.ensureWatchTimer();
  },

  /** Saves a watch's ownership and last reported step on its record. */
  async saveWatchRun(watch: RunWatch): Promise<void> {
    const operation = await this.repository.getOperation(watch.operationId);
    if (!operation?.run || operation.status !== "started") return;
    await this.repository.upsertOperation({
      ...operation,
      run: {
        kind: operation.run.kind,
        id: operation.run.id,
        ...(watch.owned ? {} : { followOnly: true as const }),
        // Hashed: a restart compares it with the run's current step.
        reportedHandoff: watch.reportedHandoff
          ? { key: hashArguments(watch.reportedHandoff.key) }
          : null,
      },
    });
  },

  ensureWatchTimer(): void {
    if (this.watchTimer || this.closed) return;
    this.watchTimer = setInterval(() => {
      void this.checkWatches();
    }, this.options.watchIntervalMs ?? 4_000);
  },

  /** Returns a live activity line for an active background watch when no turn is running. */
  activeWatchActivity(conversationId: string): AssistantActivity | null {
    for (const watch of this.watches.values()) {
      if (watch.conversationId !== conversationId) continue;
      if (watch.reportedHandoff && !watch.seenWorking) continue;
      if (watch.lastActivityLabel) {
        return {
          label: watch.lastActivityLabel,
          toolName: "watch_run",
          startedAt: watch.startedAt,
        };
      }
    }
    return null;
  },

  /** Clears the activity line once nothing runs in this conversation. */
  async clearIdleActivity(conversationId: string): Promise<void> {
    if (this.live.has(conversationId) || this.closed) return;
    await this.emit(conversationId, null, {
      type: "activity",
      activity: this.activeWatchActivity(conversationId),
    });
  },

  /** Called by the host whenever the workspace changed. */
  notifyWorkspaceChanged(): void {
    if (this.linkedQuestions.size > 0 && !this.questionSyncPending) {
      this.questionSyncPending = true;
      setTimeout(() => {
        this.questionSyncPending = false;
        void this.closeQuestionsAnsweredElsewhere();
      }, 300);
    }
    if (this.watches.size === 0) return;
    if (this.watchCheckInFlight) {
      this.watchCheckQueued = true;
      return;
    }
    if (this.watchCheckPending) return;
    this.watchCheckPending = true;
    setTimeout(
      () => {
        this.watchCheckPending = false;
        void this.checkWatches();
      },
      Math.max(150, Math.min(1_000, this.watchCheckRestUntil - Date.now())),
    );
  },

  checkWatches(): Promise<void> {
    if (this.watchCheckInFlight) return this.watchCheckInFlight;
    const startedAt = Date.now();
    const check = this.checkWatchesOnce().finally(() => {
      this.watchCheckInFlight = null;
      // Coalesce bursts of updates while clearing settled runs promptly.
      const finishedAt = Date.now();
      this.watchCheckRestUntil =
        finishedAt + Math.min(1_000, 2 * (finishedAt - startedAt));
      if (this.watchCheckQueued && this.watches.size > 0 && !this.closed) {
        this.watchCheckQueued = false;
        void this.checkWatches();
      }
    });
    this.watchCheckInFlight = check;
    return check;
  },

  async checkWatchesOnce(): Promise<void> {
    if (this.watches.size === 0) {
      if (this.watchTimer) clearInterval(this.watchTimer);
      this.watchTimer = null;
      return;
    }
    for (const [key, watch] of [...this.watches]) {
      if (this.watches.get(key) !== watch) continue;
      let status;
      try {
        status = await readRunStatus(this.ports, watch.run);
      } catch {
        continue;
      }
      // Stop or deleting the chat while the run was read ends the watch.
      if (this.watches.get(key) !== watch) continue;
      if (status.jobIds) watch.run.jobIds = status.jobIds;
      if (!status.done) {
        if (watch.resumedAt !== undefined || watch.reportedHandoff)
          watch.seenWorking = true;
        const label = updateWatchLabel(watch, status, this);
        if (label === null) {
          await this.clearIdleActivity(watch.conversationId);
        } else if (label !== undefined) {
          await this.emit(
            watch.conversationId,
            null,
            {
              type: "activity",
              activity: {
                label,
                toolName: "watch_run",
                startedAt: watch.startedAt,
              },
            },
            false,
          );
        }
        const milestone = newWatchMilestone(watch, status);
        if (milestone) {
          await this.appendNotice(
            watch.conversationId,
            null,
            "continued",
            milestone.text,
          );
        }
        continue;
      }
      if (isReportedHandoff(watch, status)) {
        if (watch.lastActivityLabel !== undefined) {
          delete watch.lastActivityLabel;
          await this.clearIdleActivity(watch.conversationId);
        }
        continue;
      }
      if (isEarlyResumeEnding(watch)) {
        if (watch.lastActivityLabel !== undefined) {
          delete watch.lastActivityLabel;
          await this.clearIdleActivity(watch.conversationId);
        }
        continue;
      }
      if (status.pendingHandoffKey) {
        // Report the first handoff, then leave a durable watch on the same
        // application. Its page can resume outside the assistant's turn.
        watch.reportedHandoff = {
          key: status.pendingHandoffKey,
          resultKey: status.resultKey,
        };
        watch.seenWorking = false;
        delete watch.resumedAt;
        delete watch.lastActivityLabel;
        // Saved first, so a restart never reports this step a second time.
        await this.saveWatchRun(watch);
        await this.clearIdleActivity(watch.conversationId);
        await this.continueAfterRun(watch, status.summary, status.details, {
          hasPendingHandoff: true,
        });
        continue;
      }
      this.watches.delete(key);
      await this.clearIdleActivity(watch.conversationId);
      const operation = await this.repository.getOperation(watch.operationId);
      if (operation) {
        await this.repository.upsertOperation({
          ...operation,
          status: "committed",
          resultSummary: status.summary.slice(0, 2_000),
          endedAt: this.now(),
        });
      }
      await this.continueAfterRun(watch, status.summary, status.details);
    }
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "activeWatchActivity"
    | "appendNotice"
    | "checkWatches"
    | "checkWatchesOnce"
    | "clearIdleActivity"
    | "closeQuestionsAnsweredElsewhere"
    | "closed"
    | "continueAfterRun"
    | "createId"
    | "emit"
    | "ensureWatchTimer"
    | "linkedQuestions"
    | "live"
    | "now"
    | "options"
    | "ports"
    | "questionSyncPending"
    | "repository"
    | "saveWatchRun"
    | "watchCheckInFlight"
    | "watchCheckPending"
    | "watchCheckQueued"
    | "watchCheckRestUntil"
    | "watchTimer"
    | "watches"
  >
>;

type WatchStatus = Awaited<ReturnType<typeof readRunStatus>>;
function updateWatchLabel(
  watch: RunWatch,
  status: WatchStatus,
  host: Pick<SessionHostContext, "live" | "closed">,
): string | null | undefined {
  if (status.liveActivity) {
    const nextLabel = status.liveActivity.slice(0, 200);
    if (watch.lastActivityLabel !== nextLabel) {
      watch.lastActivityLabel = nextLabel;
      if (!host.live.has(watch.conversationId) && !host.closed)
        return nextLabel;
    }
  } else if (watch.lastActivityLabel !== undefined) {
    delete watch.lastActivityLabel;
    return null;
  }
  return undefined;
}
function newWatchMilestone(watch: RunWatch, status: WatchStatus) {
  if (status.milestone) {
    watch.emittedMilestones ??= new Set();
    if (!watch.emittedMilestones.has(status.milestone.key)) {
      watch.emittedMilestones.add(status.milestone.key);
      return status.milestone;
    }
  }
  return null;
}
function isReportedHandoff(watch: RunWatch, status: WatchStatus) {
  return (
    watch.reportedHandoff &&
    !watch.seenWorking &&
    (status.pendingHandoffKey === watch.reportedHandoff.key ||
      (!status.pendingHandoffKey &&
        status.resultKey === watch.reportedHandoff.resultKey))
  );
}
function isEarlyResumeEnding(watch: RunWatch) {
  return (
    watch.resumedAt !== undefined &&
    !watch.seenWorking &&
    !watch.reportedHandoff &&
    Date.now() - watch.resumedAt < RESUME_GRACE_MS
  );
}
