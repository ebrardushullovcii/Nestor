import { type AssistantHostPorts } from "./tool-contracts";
import {
  type LiveTurn,
  type AssistantModelHandle,
  type SessionHostContext,
} from "../session-state/session-host-state";
import {
  readAssistantLiveWork,
  type AssistantLiveWork,
} from "../run-progress/work-state";
import { type AgentLoopMessage } from "@nestor/agent-runtime";
import { type AssistantMessage } from "@nestor/contracts";
import type * as AssistantPrompt from "../prompt";

/** How long one turn's model steps reuse a read of running work. */
const LIVE_WORK_REUSE_MS = 3_000;

export function textOf(message: AssistantMessage): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

export const sessionTurnContext = {
  readPersonalState() {
    return this.ports.readPersonalState();
  },

  /**
   * Running work for the context block, whoever started it. Read fresh when
   * a message arrives; between model steps of one turn a few seconds' reuse
   * keeps every step from repeating the same reads.
   */
  liveWork(
    conversationId: string,
    snapshot: Awaited<ReturnType<AssistantHostPorts["readPersonalState"]>>,
    fresh = false,
  ): Promise<AssistantLiveWork> {
    const cached = this.liveWorkCache.get(conversationId);
    if (!fresh && cached && Date.now() - cached.at < LIVE_WORK_REUSE_MS)
      return cached.value;
    const searchIds = new Set<string>();
    for (const watch of this.watches.values())
      if (
        watch.conversationId === conversationId &&
        watch.run.kind === "discovery"
      )
        searchIds.add(watch.run.id);
    const value = readAssistantLiveWork(this.ports, snapshot, { searchIds });
    this.liveWorkCache.set(conversationId, { at: Date.now(), value });
    return value;
  },

  async buildOpeningMessage(
    live: LiveTurn,
    buildContextBlock: typeof AssistantPrompt.buildContextBlock,
    hostNote?: string,
  ): Promise<AgentLoopMessage> {
    const conversationId = live.turn.conversationId;
    const snapshot = await this.readPersonalState();
    const resultSets = live.sourceMessage
      ? await this.resultSetsFor(live.sourceMessage)
      : [];
    const plan =
      (
        await this.repository.listPlans({ conversationId, status: "active" })
      )[0] ?? null;
    await this.closeQuestionsAnsweredElsewhere();
    const settledElsewhere = this.answeredElsewhere.get(conversationId) ?? [];
    this.answeredElsewhere.delete(conversationId);
    const block = [
      buildContextBlock({
        context: live.sourceMessage?.context ?? null,
        resultSets,
        snapshot,
        work: await this.liveWork(conversationId, snapshot, true),
        plan,
        grants: await this.repository.listGrants(conversationId),
        recentReceipts: await this.recentReversibleReceipts(conversationId),
        pendingQuestions: [],
        now: this.now(),
      }),
      ...settledElsewhere,
    ].join("\n");
    if (hostNote) {
      return {
        role: "user",
        content: `[Job Finder, not the person] ${hostNote}\n${block}`,
      };
    }
    return {
      role: "user",
      content: `${live.sourceMessage ? textOf(live.sourceMessage) : ""}\n${block}`,
    };
  },

  async takeSteering(
    live: LiveTurn,
    buildContextBlock: typeof AssistantPrompt.buildContextBlock,
  ): Promise<string[]> {
    const conversationId = live.turn.conversationId;
    const ids = await this.repository.listPendingMessageIds(conversationId);
    if (ids.length === 0) return [];
    const texts: string[] = [];
    const taken: string[] = [];
    const messages = await Promise.all(
      ids.map((id) => this.repository.getMessage(id)),
    );
    if (messages.some((message) => message?.origin === "sidebar"))
      live.answeringPerson = true;
    for (const [index, id] of ids.entries()) {
      const message = messages[index];
      // Asking about an update ends the turn, which would drop the answer the
      // person is waiting for. The update starts its own turn after this one.
      if (message && message.origin !== "sidebar" && live.answeringPerson)
        continue;
      taken.push(id);
      this.updateSources.delete(id);
      if (!message) continue;
      if (message.origin === "sidebar") {
        // The newest message the person typed is what authorizes from here on.
        live.sourceMessage = message;
        const resultSets = await this.resultSetsFor(message);
        const snapshot = await this.readPersonalState();
        const block = buildContextBlock({
          context: message.context,
          resultSets,
          snapshot,
          work: await this.liveWork(conversationId, snapshot, true),
          plan: null,
          grants: [],
          recentReceipts: await this.recentReversibleReceipts(conversationId),
          pendingQuestions: [],
          now: this.now(),
        });
        texts.push(
          `[New message from the person while you were working] ${textOf(message)}\n${block}`,
        );
      } else {
        texts.push(`[Job Finder, not the person] ${textOf(message)}`);
      }
    }
    await this.repository.removePendingMessages(conversationId, taken);
    return texts;
  },

  // ---------------------------------------------------------------------------
  // The per-turn session tools work through
  // ---------------------------------------------------------------------------
  contextMaxChars(handle: AssistantModelHandle) {
    return Math.floor(
      (this.options.budgetOverrideTokens ??
        (handle.capabilities.contextWindowTokens -
          handle.capabilities.reservedOutputTokens) *
          0.8) * 3.6,
    );
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "answeredElsewhere"
    | "closeQuestionsAnsweredElsewhere"
    | "liveWork"
    | "liveWorkCache"
    | "now"
    | "options"
    | "ports"
    | "readPersonalState"
    | "recentReversibleReceipts"
    | "repository"
    | "resultSetsFor"
    | "updateSources"
    | "watches"
  >
>;
