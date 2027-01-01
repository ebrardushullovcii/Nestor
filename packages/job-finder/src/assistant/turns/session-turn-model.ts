import type {
  createContextParts,
  runConversationTurn,
} from "@nestor/agent-runtime";
import {
  type ConversationModel,
  estimateJsonTokens,
  estimateTokens,
  withStatusArgument,
} from "@nestor/agent-runtime";
import type { assistantModelToolDefinition } from "./tool-kit";
import { type AssistantTurnSession } from "./tool-kit";
import {
  type LiveTurn,
  type AssistantModelHandle,
  type SessionHostContext,
} from "../session-state/session-host-state";
import { assembleModelInput } from "./context-assembly";
import type * as AssistantPrompt from "../prompt";

interface TurnModelInput {
  live: LiveTurn;
  handle: AssistantModelHandle;
  session: AssistantTurnSession;
  tools: Parameters<typeof runConversationTurn>[0]["tools"];
  definitions: () => ReturnType<typeof assistantModelToolDefinition>[];
  calibrator: ReturnType<SessionHostContext["calibratorFor"]>;
  systemPrompt: string;
  contextTime: string;
  contextParts: ReturnType<typeof createContextParts>;
  buildContextBlock: typeof AssistantPrompt.buildContextBlock;
}

export interface TurnModelRun {
  lastEstimate: number;
  recoverEmptyReply: boolean;
  model: ConversationModel;
}

export function turnModelOptions(
  this: Pick<
    SessionHostContext,
    | "contextMaxChars"
    | "log"
    | "appendNotice"
    | "takeSteering"
    | "readPersonalState"
    | "resultSetsFor"
    | "liveWork"
    | "recentReversibleReceipts"
    | "repository"
    | "now"
    | "createId"
    | "options"
    | "describeOrderedLists"
    | "onTurnEvent"
  >,
  input: TurnModelInput,
  run: TurnModelRun,
): Parameters<typeof runConversationTurn>[0] {
  const {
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
  } = input;
  const conversationId = live.turn.conversationId;
  return {
    contextParts,
    contextMaxChars: this.contextMaxChars(handle),
    model: {
      chatWithTools: async (messages, schemas, callOptions) => {
        const response = await run.model.chatWithTools(
          messages,
          schemas,
          callOptions,
        );
        this.log("Assistant input budget", {
          messageTokens: estimateTokens(messages),
          schemaTokens: estimateJsonTokens(schemas),
          toolCount: schemas.length,
          reportedInputTokens: response.usage?.inputTokens ?? null,
        });
        return response;
      },
    },
    tools,
    getToolDefinitions: definitions,
    onOutputLimitRetry: () =>
      this.appendNotice(
        conversationId,
        live.turn.id,
        "continued",
        "The AI reply was too long. Asking it to continue in smaller pieces.",
      ),
    onEmptyReply: async (detail) => {
      run.recoverEmptyReply = true;
      // A fresh provider cache key mirrors the successful new-chat path;
      // the canonical request, grants and current actions stay in this turn.
      run.model = handle.createModel(
        `${conversationId}:recovery:${live.turn.id}`,
      );
      this.log(
        "Empty Assistant response; retrying with completed tool history removed",
        {
          conversationId,
          estimatedInputTokens: run.lastEstimate,
          toolCount: definitions().length,
          ...detail,
        },
      );
      await this.appendNotice(
        conversationId,
        live.turn.id,
        "continued",
        "The AI returned an empty reply. Retrying your request with a shorter context.",
      );
    },
    signal: live.controller.signal,
    isCurrent: () => live.generation === live.turn.generation,
    takeSteering: () => this.takeSteering(live, buildContextBlock),
    assembleMessages: async (turnMessages) => {
      const current = await this.readPersonalState();
      const currentContext = buildContextBlock({
        context: live.sourceMessage?.context ?? null,
        resultSets: live.sourceMessage
          ? await this.resultSetsFor(live.sourceMessage)
          : [],
        snapshot: current,
        work: await this.liveWork(conversationId, current),
        plan: await session.plans.active(),
        grants: await session.grants.list(),
        recentReceipts: await this.recentReversibleReceipts(conversationId),
        pendingQuestions: [],
        now: contextTime,
      });
      const toolSchemaTokens = estimateJsonTokens(
        definitions().map(withStatusArgument),
      );
      const messages = await assembleModelInput({
        losslessContextParts: true,
        repository: this.repository,
        conversationId,
        activeTurnId: live.turn.id,
        recoverEmptyReply: run.recoverEmptyReply,
        systemPrompt,
        currentContext,
        turnMessages,
        contextWindowTokens: handle.capabilities.contextWindowTokens,
        reservedOutputTokens: handle.capabilities.reservedOutputTokens,
        toolSchemaTokens,
        calibrator,
        summarize: handle.summarize
          ? (prompt) => handle.summarize!(conversationId, prompt)
          : null,
        onCompacted: async () => {
          await this.appendNotice(
            conversationId,
            live.turn.id,
            "compacted",
            "Earlier messages were summarized to make room.",
          );
        },
        now: this.now,
        createId: this.createId,
        budgetOverrideTokens: this.options.budgetOverrideTokens ?? null,
        pinnedAfterSummary: () => this.describeOrderedLists(conversationId),
      });
      // Provider usage includes tools too; treating that as message-only
      // usage inflated the learned ratio and compacted history too early.
      run.lastEstimate = estimateTokens(messages) + toolSchemaTokens;
      return messages;
    },
    onEvent: (event) =>
      this.onTurnEvent(live, event, calibrator, () => run.lastEstimate),
  };
}
