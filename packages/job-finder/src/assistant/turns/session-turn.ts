import {
  turnConversationTools,
  turnToolCatalog,
  turnToolDefinitions,
} from "./session-turn-catalog";
import { type TurnModelRun, turnModelOptions } from "./session-turn-model";
import {
  replyTurnOptions,
  stoppedTurnOptions,
  unfinishedTurnOptions,
  failedTurnOptions,
} from "./session-turn-result";
import {
  type LiveTurn,
  type SessionHostContext,
} from "../session-state/session-host-state";
import {
  createContextParts,
  runConversationTurn,
  type AgentLoopMessage,
} from "@nestor/agent-runtime";
import { type AssistantMessage, type AssistantTurn } from "@nestor/contracts";
import { AssistantContextOverflowError } from "./context-assembly";

import {
  AI_ACCESS_STEPS,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
} from "@nestor/ai-providers/access-state";

export const sessionTurn = {
  async startTurn(
    conversationId: string,
    sourceMessage: AssistantMessage | null,
    trigger: AssistantTurn["trigger"],
    hostNote?: string,
  ): Promise<AssistantTurn | null> {
    if (this.closed) return null;
    const generation = ++this.generationCounter;
    const turn: AssistantTurn = {
      id: this.createId("assistant_turn"),
      conversationId,
      trigger,
      sourceMessageId: sourceMessage?.id ?? null,
      status: "running",
      generation,
      startedAt: this.now(),
      endedAt: null,
      model: null,
      usage: null,
      error: null,
      planId: null,
    };
    const live: LiveTurn = {
      turn,
      controller: new AbortController(),
      generation,
      replyMessageId: this.createId("assistant_message"),
      draftText: "",
      attempt: 0,
      activity: null,
      lastSignalAt: Date.now(),
      stallTimer: null,
      stallShown: false,
      modelCallInFlight: false,
      lease: null,
      sourceMessage,
      answeringPerson: trigger !== "continuation",
      outputs: { parts: [], endTurn: null, activity: [], touched: [] },
      lastPersistedDraftAt: 0,
      runsStarted: [],
    };
    this.live.set(conversationId, live);
    await this.repository.upsertTurn(turn);
    await this.emit(conversationId, turn.id, { type: "turn_updated", turn });
    void this.executeTurn(live, hostNote).catch((error: unknown) => {
      this.log("Assistant turn crashed", error);
    });
    return turn;
  },

  async executeTurn(live: LiveTurn, hostNote?: string): Promise<void> {
    const conversationId = live.turn.conversationId;
    const resolution = this.options.resolveModel();
    if (resolution.kind === "unavailable") {
      await this.finishTurn(live, {
        status: "failed",
        error: resolution.detail,
        replyParts: [
          { type: "notice", kind: "outage", text: resolution.detail },
        ],
      });
      return;
    }
    const handle = resolution.handle;
    live.turn = { ...live.turn, model: handle.name };

    const dependencies = await Promise.all([
      this.resolveHostPorts(),
      import("../tools"),
      import("../mcp"),
      import("../prompt"),
    ]).catch((error: unknown) => {
      this.log("Assistant tools could not load", error);
      return null;
    });
    // Shutdown has already marked this turn interrupted and may close the store.
    if (this.closed) return;
    if (!dependencies) {
      const text =
        "The assistant couldn't load its tools. Your message is kept. Try again.";
      await this.finishTurn(live, {
        status: "failed",
        error: text,
        replyParts: [{ type: "notice", kind: "error", text }],
      });
      return;
    }
    const [
      resolvedPorts,
      { buildAssistantToolCatalog },
      { connectAssistantMcp },
      { ASSISTANT_SYSTEM_PROMPT, buildContextBlock },
    ] = dependencies;

    // The person's message (or Job Finder's note about a finished run) goes
    // into the stored tail with its context block before the model sees it.
    const opening = await this.buildOpeningMessage(
      live,
      buildContextBlock,
      hostNote,
    );
    await this.repository.appendTranscript(conversationId, live.turn.id, [
      opening,
    ]);

    const session = this.createTurnSession(live, handle);
    const catalog = turnToolCatalog.call(this, {
      live,
      resolvedPorts,
      buildAssistantToolCatalog,
    });
    const mcp = await connectAssistantMcp(catalog.allTools, {
      service: this.service,
      ports: resolvedPorts,
      session,
    });
    const tools = turnConversationTools.call(this, {
      mcp,
      resolvedPorts,
      session,
      live,
    });
    const calibrator = this.calibratorFor(conversationId);
    const systemPrompt = ASSISTANT_SYSTEM_PROMPT;
    const contextTime = this.now();
    const definitions = turnToolDefinitions(buildAssistantToolCatalog, catalog);
    const run: TurnModelRun = {
      lastEstimate: 0,
      recoverEmptyReply: false,
      model: handle.createModel(conversationId),
    };
    const contextParts =
      this.contextParts.get(conversationId) ?? createContextParts();
    this.contextParts.set(conversationId, contextParts);

    this.startStallWatch(live);
    let result: Awaited<ReturnType<typeof runConversationTurn>>;
    try {
      result = await runConversationTurn(
        turnModelOptions.call(
          this,
          {
            live,
            handle,
            session,
            tools,
            definitions,
            calibrator,
            systemPrompt,
            contextTime,
            contextParts,
            buildContextBlock,
          },
          run,
        ),
      );
    } catch (error) {
      this.stopStallWatch(live);
      const overflow = error instanceof AssistantContextOverflowError;
      await this.repository
        .appendTranscript(
          conversationId,
          live.turn.id,
          closeStoppedTurn(
            [],
            "This request ended with an error before it was finished. Do not continue it unless the person asks again.",
          ),
        )
        .catch(() => undefined);
      await this.finishTurn(live, failedTurnOptions(error, overflow));
      return;
    } finally {
      await mcp.close();
    }
    this.stopStallWatch(live);
    await this.repository.appendTranscript(
      conversationId,
      live.turn.id,
      result.ending === "aborted" || result.ending === "superseded"
        ? [...result.turnMessages, ...closeStoppedTurn(result.turnMessages)]
        : result.turnMessages,
    );

    const usage = {
      ...result.usage,
      modelCalls: result.modelCalls,
    };
    if (result.ending === "replied" || result.ending === "stopped") {
      await this.finishTurn(live, replyTurnOptions(result, usage));
      return;
    }
    if (result.ending === "aborted" || result.ending === "superseded") {
      await this.finishTurn(live, stoppedTurnOptions(usage));
      return;
    }
    if (result.ending === "model_failed") {
      this.log("Assistant model call failed", result.error);
      const failureText = await describeModelFailure(result.error);
      await this.finishTurn(live, {
        status: "failed",
        error: failureText,
        usage,
        replyParts: [{ type: "notice", kind: "outage", text: failureText }],
      });
      return;
    }
    await this.finishTurn(live, unfinishedTurnOptions(result, usage));
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "appendNotice"
    | "buildOpeningMessage"
    | "calibratorFor"
    | "closed"
    | "contextMaxChars"
    | "contextParts"
    | "createId"
    | "createTurnSession"
    | "describeOrderedLists"
    | "emit"
    | "executeTurn"
    | "finishTurn"
    | "generationCounter"
    | "live"
    | "liveWork"
    | "log"
    | "now"
    | "onTurnEvent"
    | "options"
    | "readPersonalState"
    | "recentReversibleReceipts"
    | "repository"
    | "resolveHostPorts"
    | "resultSetsFor"
    | "service"
    | "startStallWatch"
    | "stopStallWatch"
    | "takeSteering"
    | "withOperationRecord"
  >
>;

const OUTAGE_TEXT =
  "The assistant could not reach its AI service just now. Your message is kept; send it again in a moment.";

/**
 * The failure the person reads names what actually happened: a reply cut off
 * for length is not an outage, and a service that went quiet is not the
 * person's internet.
 */
async function describeModelFailure(error: unknown): Promise<string> {
  // The AI account refused the call: only the person can fix that.
  const { getAiProviderAccessFailure } = await import("@nestor/ai-providers");
  const access = getAiProviderAccessFailure(error);
  if (access) {
    if (access.owner === "nestor")
      return "Nestor's AI service is paused. Your message is kept; send it again when it is back.";
    const step =
      access.message === AI_MODEL_NOT_CONFIGURED_MESSAGE
        ? access.message
        : AI_ACCESS_STEPS[access.reason];
    return `${step} Your message is kept; send it again once that is done.`;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (
    /\bincomplete\b|finish_reason[^a-z]*length|response:length|max(?:imum)?[\s_-]?(?:output[\s_-]?)?tokens/iu.test(
      message,
    )
  ) {
    return "The AI stopped before finishing its reply because the reply ran too long. Your message is kept; ask again, or ask for a shorter answer.";
  }
  if (/timed?\s?out|silence|idle/iu.test(message)) {
    return "The AI service stopped answering partway through. Your message is kept; send it again in a moment.";
  }
  return OUTAGE_TEXT;
}

/**
 * Closes a turn the person stopped, for the stored history the next turns
 * read. Every tool call gets a result, and an assistant line records that
 * the request ended there, so a later unrelated message is not answered
 * with the stopped work (the model would otherwise see an open request).
 */
function closeStoppedTurn(
  turnMessages: readonly AgentLoopMessage[],
  note = "Stopped by the person before this was finished. That request is closed: do not continue it or report its results unless they ask again.",
): AgentLoopMessage[] {
  const answered = new Set(
    turnMessages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  const closing: AgentLoopMessage[] = [];
  for (const message of turnMessages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      if (answered.has(call.id)) continue;
      answered.add(call.id);
      closing.push({
        role: "tool",
        toolCallId: call.id,
        content: "Stopped before this finished.",
      });
    }
  }
  closing.push({ role: "assistant", content: `[${note}]` });
  return closing;
}
