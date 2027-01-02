import type { AssistantTaskPlan } from "@nestor/contracts";
import {
  type LiveTurn,
  type SessionHostContext,
} from "../session-state/session-host-state";
import { EVENT_KEEP_LAST } from "../session-state/session-persistence";
import { textOf } from "./session-turn-context";
import {
  type ConversationTurnEvent,
  type TokenCalibrator,
} from "@nestor/agent-runtime";
import {
  type AssistantActivity,
  type AssistantMessage,
  type AssistantMessagePart,
  type AssistantTurn,
} from "@nestor/contracts";

function turnActivityLabel(trigger: AssistantTurn["trigger"]): string {
  switch (trigger) {
    case "continuation":
      return "Reviewing the latest results";
    case "recovery":
      return "Resuming the conversation";
    case "message":
      return "Reading your message";
  }
}

export const sessionTurnEvents = {
  async onTurnEvent(
    live: LiveTurn,
    event: ConversationTurnEvent,
    calibrator: TokenCalibrator,
    lastEstimate: () => number,
  ): Promise<void> {
    const conversationId = live.turn.conversationId;
    live.lastSignalAt = Date.now();
    if (live.stallShown) live.stallShown = false;
    switch (event.type) {
      case "model_call_started": {
        live.modelCallInFlight = true;
        live.draftText = "";
        // The row says what just happened and keeps the turn's own clock,
        // instead of a bare "Thinking" that restarts at 0s on every step.
        if (!live.activity || live.activity.toolName !== null) {
          await this.setActivity(live, nextTurnActivity(live));
        }
        return;
      }
      case "model_call_finished": {
        live.modelCallInFlight = false;
        if (event.usage)
          calibrator.observe(lastEstimate(), event.usage.inputTokens);
        return;
      }
      case "stream": {
        if (event.event.type === "provider_wait") {
          await this.setActivity(live, {
            label: "Waiting for the AI provider",
            toolName: null,
            startedAt: live.turn.startedAt,
          });
        } else if (event.event.type === "attempt_started") {
          live.attempt += 1;
          live.draftText = "";
          if (live.activity?.label === "Waiting for the AI provider")
            await this.setActivity(live, {
              label: turnActivityLabel(live.turn.trigger),
              toolName: null,
              startedAt: live.turn.startedAt,
            });
        } else if (event.event.type === "text_delta") {
          live.draftText += event.event.text;
          const now = Date.now();
          // Persist text in batches; the live event carries the whole draft.
          const persist = now - live.lastPersistedDraftAt > 500;
          if (persist) live.lastPersistedDraftAt = now;
          await this.emit(
            conversationId,
            live.turn.id,
            {
              type: "text_delta",
              attempt: live.attempt,
              text: live.draftText,
            },
            persist,
          );
        }
        return;
      }
      case "commentary": {
        live.draftText = "";
        await this.emit(conversationId, live.turn.id, {
          type: "text_delta",
          attempt: live.attempt,
          text: "",
        });
        await this.emit(conversationId, live.turn.id, {
          type: "progress",
          text: event.text,
        });
        return;
      }
      case "tool_started": {
        live.toolCallId = event.toolCallId;
        await this.setActivity(live, {
          label: (event.status ?? event.label).slice(0, 200),
          toolName: event.toolName,
          startedAt: live.turn.startedAt,
        });
        return;
      }
      case "tool_finished":
      case "steering_read":
        return;
    }
  },

  async setActivity(live: LiveTurn, activity: AssistantActivity | null) {
    if (this.live.get(live.turn.conversationId) !== live) return;
    live.activity = activity;
    await this.emit(live.turn.conversationId, live.turn.id, {
      type: "activity",
      activity,
    });
  },

  startStallWatch(live: LiveTurn): void {
    const stallAfter = this.options.stallAfterMs ?? 25_000;
    live.stallTimer = setInterval(() => {
      if (live.stallShown || Date.now() - live.lastSignalAt < stallAfter)
        return;
      live.stallShown = true;
      const text = live.modelCallInFlight
        ? "Still waiting for the AI service to answer."
        : live.activity?.toolName?.startsWith("browser_")
          ? "The site has not responded yet."
          : `Still working on: ${live.activity?.label ?? "the last step"}.`;
      void this.emit(live.turn.conversationId, live.turn.id, {
        type: "stall",
        text,
      });
    }, 1_000);
  },

  stopStallWatch(live: LiveTurn): void {
    if (live.stallTimer) clearInterval(live.stallTimer);
    live.stallTimer = null;
  },

  async finishTurn(
    live: LiveTurn,
    outcome: {
      status: AssistantTurn["status"];
      error: string | null;
      usage?: AssistantTurn["usage"];
      replyParts: AssistantMessagePart[];
    },
  ): Promise<void> {
    const conversationId = live.turn.conversationId;
    this.stopStallWatch(live);
    await this.releaseLease(live, "turn ended");
    let plan =
      (
        await this.repository.listPlans({ conversationId, status: "active" })
      )[0] ?? null;
    // A turn that failed or was stopped leaves no step "running" unless a
    // background run is still doing it; otherwise the checklist kept showing
    // work in progress after the error.
    const closedPlan = closeIdlePlan(plan, outcome.status, () => this.now());
    if (closedPlan) {
      plan = closedPlan;
      await this.savePlan(plan);
    }
    const parts: AssistantMessagePart[] = [
      ...outcome.replyParts,
      ...live.outputs.parts,
      ...(plan
        ? [
            {
              type: "plan" as const,
              planId: plan.id,
              title: plan.title,
              steps: plan.steps.map((step) => ({
                id: step.id,
                label: step.label,
                status: step.status,
              })),
            },
          ]
        : []),
      ...(live.outputs.activity.length > 0
        ? [
            {
              type: "activity" as const,
              entries: live.outputs.activity.slice(-80),
            },
          ]
        : []),
    ];
    if (parts.length > 0) {
      const conversation =
        await this.repository.getConversation(conversationId);
      const reply: AssistantMessage = {
        id: live.replyMessageId,
        conversationId,
        clientMessageId: null,
        role: "assistant",
        origin: "host",
        parts: parts.slice(0, 60),
        turnId: live.turn.id,
        context: null,
        contextResultSetIds: [],
        migratedFrom: null,
        createdAt: this.monotonicNow(conversation?.lastMessageAt ?? null),
        updatedAt: null,
      };
      await this.repository.upsertMessage(reply);
      if (conversation) await this.touchConversation(conversation, reply, null);
      await this.emit(conversationId, live.turn.id, {
        type: "message_added",
        message: reply,
      });
    }
    live.turn = {
      ...live.turn,
      status: outcome.status,
      endedAt: this.now(),
      error: outcome.error,
      usage: outcome.usage ?? live.turn.usage,
      planId: plan?.id ?? null,
    };
    await this.repository.upsertTurn(live.turn);
    live.draftText = "";
    await this.setActivity(live, null);
    await this.emit(conversationId, live.turn.id, {
      type: "turn_updated",
      turn: live.turn,
    });
    if (this.live.get(conversationId) === live)
      this.live.delete(conversationId);
    await this.clearIdleActivity(conversationId);
    if (
      [...this.watches.values()].some(
        (watch) => watch.conversationId === conversationId,
      )
    ) {
      void this.checkWatches();
    }
    await this.repository.pruneEvents(conversationId, EVENT_KEEP_LAST);
    this.ports.publishWorkspaceUpdate();
    // Messages that arrived after the last tool boundary start the next turn.
    if (outcome.status !== "stopped") {
      await this.startWaitingMessage(conversationId);
      return;
    }
    // A stop drops messages queued behind the stopped work; they stay visible.
    const pending = await this.repository.listPendingMessageIds(conversationId);
    await this.repository.removePendingMessages(conversationId, pending);
    for (const id of pending) this.updateSources.delete(id);
  },

  /** Start the next turn from what waited: the person's messages go first. */
  async startWaitingMessage(conversationId: string): Promise<void> {
    const pending = await this.repository.listPendingMessageIds(conversationId);
    if (pending.length === 0) return;
    const messages = await Promise.all(
      pending.map((id) => this.repository.getMessage(id)),
    );
    const index = Math.max(
      0,
      messages.findIndex((message) => message?.origin === "sidebar"),
    );
    const next = messages[index];
    await this.repository.removePendingMessages(conversationId, [
      pending[index]!,
    ]);
    if (!next) return;
    if (next.origin === "sidebar") {
      await this.startTurn(conversationId, next, "message");
      return;
    }
    // A continuation acts on the person's earlier instruction, so its grants
    // and context come from that message.
    const sourceId = this.updateSources.get(next.id);
    this.updateSources.delete(next.id);
    const source = sourceId ? await this.repository.getMessage(sourceId) : null;
    await this.startTurn(
      conversationId,
      source?.origin === "sidebar" ? source : null,
      "continuation",
      textOf(next),
    );
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "checkWatches"
    | "clearIdleActivity"
    | "emit"
    | "live"
    | "monotonicNow"
    | "now"
    | "options"
    | "ports"
    | "releaseLease"
    | "repository"
    | "savePlan"
    | "setActivity"
    | "startTurn"
    | "startWaitingMessage"
    | "stopStallWatch"
    | "touchConversation"
    | "updateSources"
    | "watches"
  >
>;

function nextTurnActivity(live: LiveTurn): AssistantActivity {
  const last = live.activity?.label ?? null;
  return {
    label: last
      ? `${last.replace(/…$/u, "")}: done. Working out the next step`.slice(
          0,
          200,
        )
      : turnActivityLabel(live.turn.trigger),
    toolName: null,
    startedAt: live.turn.startedAt,
  };
}

function closeIdlePlan(
  plan: AssistantTaskPlan | null,
  status: AssistantTurn["status"],
  now: () => string,
): AssistantTaskPlan | null {
  if (
    plan &&
    (status === "failed" || status === "stopped") &&
    plan.steps.some((step) => step.status === "running" && !step.run)
  ) {
    return {
      ...plan,
      steps: plan.steps.map((step) =>
        step.status === "running" && !step.run
          ? {
              ...step,
              status: status === "failed" ? "failed" : "cancelled",
            }
          : step,
      ),
      updatedAt: now(),
    };
  }

  return null;
}
