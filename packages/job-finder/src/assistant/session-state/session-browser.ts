import { type LiveTurn, type SessionHostContext } from "./session-host-state";
import {
  AssistantNavigationAcknowledgmentSchema,
  type AssistantNavigationAcknowledgment,
} from "@nestor/contracts";

export const sessionBrowser = {
  acknowledgeNavigation(input: AssistantNavigationAcknowledgment): void {
    const ack = AssistantNavigationAcknowledgmentSchema.parse(input);
    const pending = this.navigationRequests.get(ack.navigationRequestId);
    if (pending?.conversationId === ack.conversationId) pending.resolve(ack);
  },

  /** Hands the tab back at the end of a turn and records that it was. */
  async releaseLease(live: LiveTurn, reason: string): Promise<void> {
    const lease = live.lease;
    live.lease = null;
    if (!lease) return;
    await lease.release(reason).catch(() => undefined);
    if (lease.revoked.aborted) return;
    const record = (
      await this.repository.listLeases({
        conversationId: live.turn.conversationId,
        status: "active",
      })
    ).find((entry) => entry.id === lease.leaseId);
    if (record) {
      await this.repository
        .upsertLease({ ...record, status: "released" })
        .catch(() => undefined);
    }
  },

  recordTabTakenBack(
    conversationId: string,
    tabId: string,
    sourceMessageId: string | null,
  ): void {
    const list = this.takenBackTabs.get(conversationId) ?? [];
    list.push({ tabId, sourceMessageId });
    this.takenBackTabs.set(conversationId, list.slice(-20));
  },

  isTabTakenBack(
    conversationId: string,
    tabId: string | null,
    sourceMessageId: string | undefined,
  ): boolean {
    return (this.takenBackTabs.get(conversationId) ?? []).some(
      (entry) =>
        (tabId === null || entry.tabId === tabId) &&
        entry.sourceMessageId === (sourceMessageId ?? null),
    );
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    "navigationRequests" | "repository" | "takenBackTabs"
  >
>;
