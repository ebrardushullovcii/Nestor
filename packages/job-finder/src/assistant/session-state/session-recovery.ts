import type {
  AssistantConversation,
  AssistantOperation,
  AssistantRunRef,
} from "@nestor/contracts";
import type { RunWatch } from "./session-host-state";
import { runWatchKey } from "../run-progress/session-run-watches";
import { hashArguments } from "./session-operation-identity";
import { type SessionHostContext } from "./session-host-state";
import { readRunStatus } from "../run-progress/run-watch";

export const sessionRecovery = {
  // ---------------------------------------------------------------------------
  // Recovery, migration, shutdown
  // ---------------------------------------------------------------------------

  /**
   * After a restart: turns that were running are marked interrupted, runs a
   * conversation waited on are watched again, and messages accepted but not
   * yet read start their turn. Nothing uncertain is replayed.
   */
  async recover(): Promise<void> {
    for (const turn of await this.repository.listTurnsByStatus([
      "running",
      "queued",
    ])) {
      if (this.live.has(turn.conversationId)) continue;
      await this.repository.upsertTurn({
        ...turn,
        status: "interrupted",
        endedAt: this.now(),
        error: "The app closed while this was running.",
      });
      await this.appendNotice(
        turn.conversationId,
        turn.id,
        "interrupted",
        "The app closed while I was working on this. Anything already saved is kept; ask again to carry on.",
      );
    }
    for (const conversation of await this.repository.listConversations()) {
      const operations = await this.repository.listOperations(conversation.id, {
        runOnly: true,
      });
      for (const operation of [...operations].sort((left, right) =>
        left.startedAt.localeCompare(right.startedAt),
      )) {
        if (!isRecoverableWatch(operation)) continue;
        const saved = operation.run;
        let restoredJobIds: string[] = [];
        if (watchHasSavedJobList(saved)) {
          const savedSet = await this.repository.getResultSet(saved.id);
          if (!savedSet || savedSet.itemIds.length === 0) {
            await this.repository.upsertOperation({
              ...operation,
              status: "committed",
              resultSummary:
                "This batch watch could not be restored because its job list was no longer saved.",
              endedAt: this.now(),
            });
            continue;
          }
          restoredJobIds = [...savedSet.itemIds];
        }
        const run = { kind: saved.kind, id: saved.id, jobIds: restoredJobIds };
        const owned = saved.followOnly !== true;
        const key = runWatchKey(conversation.id, run);
        const existing = this.watches.get(key);
        if (existing && run.kind === "apply_run") {
          if (owned && !existing.owned) {
            existing.owned = true;
            await this.saveWatchRun(existing);
          }
          await this.repository.upsertOperation({
            ...operation,
            status: "committed",
            resultSummary:
              "The original watch already follows this application in this conversation.",
            endedAt: this.now(),
          });
          continue;
        }
        // A watch that can no longer be read (its run is gone or was saved
        // in an older shape) ends here; it must not stop the others.
        let applicationStatus: Awaited<
          ReturnType<typeof readRunStatus>
        > | null = null;
        try {
          applicationStatus =
            operation.run.kind === "apply_run"
              ? await readRunStatus(this.ports, run)
              : null;
        } catch {
          await this.repository.upsertOperation({
            ...operation,
            status: "failed",
            resultSummary: "This watch could not be read after the restart.",
            endedAt: this.now(),
          });
          continue;
        }
        this.watches.set(
          key,
          restoredWatch({
            conversation,
            operation,
            saved,
            run,
            owned,
            applicationStatus,
          }),
        );
      }
      const pending = await this.repository.listPendingMessageIds(
        conversation.id,
      );
      if (pending.length > 0 && !this.live.has(conversation.id)) {
        const first = await this.repository.getMessage(pending[0]!);
        await this.repository.removePendingMessages(conversation.id, [
          pending[0]!,
        ]);
        if (first?.origin === "sidebar")
          await this.startTurn(conversation.id, first, "recovery");
      }
    }
    if (this.watches.size > 0) this.ensureWatchTimer();
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "appendNotice"
    | "ensureWatchTimer"
    | "live"
    | "now"
    | "ports"
    | "repository"
    | "saveWatchRun"
    | "startTurn"
    | "watches"
  >
>;

function isRecoverableWatch(
  operation: AssistantOperation,
): operation is AssistantOperation & {
  run: NonNullable<AssistantOperation["run"]>;
} {
  return !(operation.status !== "started" || !operation.run);
}
function watchHasSavedJobList(saved: NonNullable<AssistantOperation["run"]>) {
  return saved.kind === "apply_batch" || saved.kind === "apply_queue";
}
function restoredWatch({
  conversation,
  operation,
  saved,
  run,
  owned,
  applicationStatus,
}: {
  conversation: AssistantConversation;
  operation: AssistantOperation;
  saved: NonNullable<AssistantOperation["run"]>;
  run: AssistantRunRef;
  owned: boolean;
  applicationStatus: Awaited<ReturnType<typeof readRunStatus>> | null;
}): RunWatch {
  // A step waiting on the person now is quiet only if the chat already
  // reported it. Records saved before that was kept assume it was.
  const pendingKey = applicationStatus?.pendingHandoffKey;
  const alreadyReported =
    pendingKey !== undefined &&
    (saved.reportedHandoff === undefined ||
      saved.reportedHandoff?.key === hashArguments(pendingKey));
  return {
    conversationId: conversation.id,
    run,
    note: operation.resultSummary ?? "A background run",
    operationId: operation.id,
    sourceMessageId: operation.receiptId,
    startedAt: operation.startedAt,
    owned,
    emittedMilestones: new Set(),
    ...(applicationStatus?.pendingHandoffKey && alreadyReported
      ? {
          reportedHandoff: {
            key: applicationStatus.pendingHandoffKey,
            resultKey: applicationStatus.resultKey,
          },
          seenWorking: false,
        }
      : {}),
  };
}
