import { runWatchKey } from "../run-progress/session-run-watches";
import { type SessionHostContext } from "./session-host-state";
import { type AssistantRunRef } from "@nestor/contracts";

export const sessionCancellation = {
  async stop(conversationId: string, reason = "Stopped."): Promise<void> {
    const live = this.live.get(conversationId);
    if (!live) {
      // Nothing is thinking, but background work this conversation is
      // following still stops, and stays stopped after a restart.
      await this.stopWatchedRuns(conversationId, []);
      return;
    }
    live.controller.abort(new DOMException(reason, "AbortError"));
    // Fence: nothing this turn dispatches from now on may land.
    live.generation = -1;
    await this.stopWatchedRuns(conversationId, live.runsStarted);
    for (const plan of await this.repository.listPlans({
      conversationId,
      status: "active",
    })) {
      await this.savePlan({
        ...plan,
        status: "cancelled",
        steps: plan.steps.map((step) =>
          ["done", "failed", "skipped"].includes(step.status)
            ? step
            : { ...step, status: "cancelled" },
        ),
        updatedAt: this.now(),
      });
    }
    await this.releaseLease(live, "stopped");
  },

  /**
   * Cancels the runs this conversation started and ends its follow-up of
   * runs the person started elsewhere (those carry on), then closes the
   * watch records, so recovery after a restart continues neither.
   */
  async stopWatchedRuns(
    conversationId: string,
    startedThisTurn: readonly AssistantRunRef[],
  ): Promise<void> {
    const owned = new Map<string, AssistantRunRef>();
    for (const run of startedThisTurn)
      owned.set(runWatchKey(conversationId, run), run);
    for (const [key, watch] of [...this.watches]) {
      if (watch.conversationId !== conversationId) continue;
      if (watch.owned) owned.set(key, watch.run);
      this.watches.delete(key);
    }
    for (const run of owned.values()) await this.cancelRun(run);
    for (const operation of await this.repository.listOperations(
      conversationId,
      { runOnly: true },
    )) {
      if (operation.status !== "started") continue;
      await this.repository.upsertOperation({
        ...operation,
        status: "cancelled",
        resultSummary: operation.run?.followOnly
          ? "The chat stopped following this. The application itself was not stopped."
          : "Stopped by the person.",
        endedAt: this.now(),
      });
    }
    await this.clearIdleActivity(conversationId);
  },

  async cancelRun(run: AssistantRunRef): Promise<void> {
    try {
      if (run.kind === "discovery") {
        await this.ports.executeAction?.("stop-search", {});
      } else if (run.kind === "apply_batch") {
        const numericIds = [
          ...new Set(
            run.jobIds
              .map(Number)
              .filter((id) => Number.isSafeInteger(id) && id > 0),
          ),
        ];
        for (let offset = 0; offset < numericIds.length; offset += 200) {
          const rows = await this.ports.readCommand("applications_for_jobs", {
            jobIds: numericIds.slice(offset, offset + 200),
          });
          for (const row of cancellableApplications(rows)) {
            await this.ports.executeAction?.("stop-application", {
              id: row.id,
            });
          }
        }
      } else if (run.kind === "apply_run") {
        await this.ports.executeAction?.("stop-application", {
          id: Number(run.id),
        });
      } else if (run.kind === "source_check") {
        await this.service.cancelSourceDebug(run.id);
      }
    } catch (error) {
      this.log("Could not cancel a run on stop", error);
    }
  },

  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    for (const [conversationId, live] of this.live) {
      live.controller.abort(
        new DOMException("The app is closing.", "AbortError"),
      );
      this.stopStallWatch(live);
      await this.releaseLease(live, "app closing");
      await this.repository.upsertTurn({
        ...live.turn,
        status: "interrupted",
        endedAt: this.now(),
        error: "The app closed while this was running.",
      });
      this.live.delete(conversationId);
    }
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "cancelRun"
    | "clearIdleActivity"
    | "closed"
    | "live"
    | "log"
    | "now"
    | "ports"
    | "releaseLease"
    | "repository"
    | "savePlan"
    | "service"
    | "stopStallWatch"
    | "stopWatchedRuns"
    | "watchTimer"
    | "watches"
  >
>;

function* cancellableApplications<T extends { state: string }>(
  rows: readonly T[],
) {
  for (const row of rows) {
    if (["queued", "running", "submitting"].includes(row.state)) yield row;
  }
}
