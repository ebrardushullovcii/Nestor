import { titleFrom } from "./session-messages";
import { type SessionHostContext } from "./session-host-state";
import {
  createTokenCalibrator,
  type TokenCalibrator,
} from "@nestor/agent-runtime";
import {
  type AssistantConversation,
  type AssistantEventPayload,
  type AssistantMessage,
  type AssistantTaskPlan,
} from "@nestor/contracts";

import { type AssistantHandleStore } from "../turns/tool-kit";

export const EVENT_KEEP_LAST = 2_000;

export const sessionPersistence = {
  async savePlan(plan: AssistantTaskPlan): Promise<void> {
    await this.repository.upsertPlan(plan);
    await this.emit(plan.conversationId, null, { type: "plan_updated", plan });
  },

  async touchConversation(
    conversation: AssistantConversation,
    message: AssistantMessage,
    titleSource: string | null,
  ): Promise<void> {
    const current =
      (await this.repository.getConversation(conversation.id)) ?? conversation;
    const next: AssistantConversation = {
      ...current,
      title:
        current.title === "New chat" && titleSource
          ? titleFrom(titleSource)
          : current.title,
      updatedAt: this.now(),
      lastMessageAt: message.createdAt,
      messageCount: await this.repository.countMessages(conversation.id),
    };
    await this.repository.upsertConversation(next);
    await this.emit(conversation.id, null, {
      type: "conversation_updated",
      conversation: next,
    });
  },

  monotonicNow(previous: string | null): string {
    const now = Date.parse(this.now());
    const floor = previous ? Date.parse(previous) + 1 : 0;
    return new Date(Math.max(now, floor)).toISOString();
  },

  handleStoreFor(conversationId: string): AssistantHandleStore {
    let store = this.handles.get(conversationId);
    if (!store) {
      store = createHandleStore(conversationId.slice(-8));
      this.handles.set(conversationId, store);
    }
    return store;
  },

  calibratorFor(conversationId: string): TokenCalibrator {
    let calibrator = this.calibrators.get(conversationId);
    if (!calibrator) {
      calibrator = createTokenCalibrator();
      this.calibrators.set(conversationId, calibrator);
    }
    return calibrator;
  },

  async emit(
    conversationId: string,
    turnId: string | null,
    payload: AssistantEventPayload,
    persist = true,
  ): Promise<void> {
    if (persist) {
      const event = await this.repository.appendEvent({
        conversationId,
        turnId,
        payload,
        at: this.now(),
      });
      this.options.publish(event);
      return;
    }
    // Unpersisted live text: sequence 0 tells the renderer not to advance
    // its cursor on it.
    this.options.publish({
      conversationId,
      sequence: 0,
      turnId,
      at: this.now(),
      payload,
    });
  },

  log(message: string, detail?: unknown): void {
    (
      this.options.log ??
      ((text, extra) => console.warn(`[assistant] ${text}`, extra ?? ""))
    )(message, detail);
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    "calibrators" | "emit" | "handles" | "now" | "options" | "repository"
  >
>;

/**
 * Long tool outputs kept for paging (`read_result` with a handle). Handles
 * live for the process; after a restart the tool is simply run again.
 */
export function createHandleStore(prefix: string): AssistantHandleStore {
  const values = new Map<string, { summary: string; items: unknown[] }>();
  let counter = 0;
  return {
    put(summary, items) {
      counter += 1;
      const handle = `${prefix}_h${counter}`;
      values.set(handle, { summary, items: [...items] });
      return { handle, total: items.length };
    },
    read(handle, cursor, limitCount) {
      const stored = values.get(handle);
      if (!stored) return null;
      const items = stored.items.slice(cursor, cursor + limitCount);
      const next = cursor + items.length;
      return {
        summary: stored.summary,
        items,
        total: stored.items.length,
        next: next < stored.items.length ? next : null,
      };
    },
  };
}
