import { turnChangeTools } from "./session-tool-changes";

import { turnProgressTools } from "./session-tool-progress";
import { turnNavigationTools } from "./session-tool-navigation";
import { turnBrowserTools } from "./session-tool-browser";
import {
  type LiveTurn,
  type AssistantModelHandle,
  type SessionHostContext,
} from "../session-state/session-host-state";
import { hashArguments } from "../session-state/session-operation-identity";
import { type AssistantHostPorts } from "./tool-contracts";
import type { toConversationTool, AssistantTurnSession } from "./tool-kit";
import {
  AssistantToolError,
  readPageCharacters,
  type AssistantTurnSession,
} from "./tool-kit";
import type { AssistantResultSet } from "@nestor/contracts";

export const sessionToolOperations = {
  async resolveHostPorts(): Promise<AssistantHostPorts> {
    if (this.ports.commands || !this.ports.loadCommands) return this.ports;
    this.loadedCommandsPromise ??= this.ports.loadCommands().catch((error) => {
      this.loadedCommandsPromise = null;
      throw error;
    });
    const commands = await this.loadedCommandsPromise;
    return { ...this.ports, commands };
  },

  // ---------------------------------------------------------------------------
  // Operations: every tool call has an id and a lifecycle
  // ---------------------------------------------------------------------------
  withOperationRecord(
    tool: ReturnType<typeof toConversationTool>,
    live: LiveTurn,
    effect: "read" | "local_write" | "external",
  ): ReturnType<typeof toConversationTool> {
    if (effect === "read") return tool;
    const conversationId = live.turn.conversationId;
    return {
      ...tool,
      execute: async (raw, context) => {
        const argumentsHash = hashArguments(raw);
        const toolName = tool.definition.function.name;
        const previous = await this.repository.findOperationByArguments({
          conversationId,
          turnId: live.turn.id,
          toolName,
          argumentsHash,
        });
        if (
          previous?.status === "committed" &&
          toolName !== "send_application"
        ) {
          return {
            kind: "ok",
            content: `Already done in this turn: ${previous.resultSummary ?? "done"}`,
          };
        }
        const operation = {
          id: this.createId("assistant_operation"),
          conversationId,
          turnId: live.turn.id,
          toolName,
          argumentsHash,
          status: "started" as const,
          resultSummary: null,
          receiptId: null,
          run: null,
          startedAt: this.now(),
          endedAt: null,
        };
        await this.repository.upsertOperation(operation);
        try {
          const outcome = await tool.execute(raw, context);
          const failed =
            outcome.kind === "ok" &&
            (outcome.status === "failed" || outcome.status === "refused");
          await this.repository.upsertOperation({
            ...operation,
            status: failed ? "failed" : "committed",
            resultSummary:
              outcome.kind === "ok"
                ? outcome.content.split("\n")[0]!.slice(0, 2_000)
                : outcome.kind === "finish"
                  ? outcome.finish.reason
                  : null,
            endedAt: this.now(),
          });
          return outcome;
        } catch (error) {
          await this.repository.upsertOperation({
            ...operation,
            status:
              effect === "external" && live.controller.signal.aborted
                ? "uncertain"
                : "cancelled",
            endedAt: this.now(),
          });
          throw error;
        }
      },
    };
  },

  createTurnSession(
    live: LiveTurn,
    handle: AssistantModelHandle,
  ): AssistantTurnSession {
    const conversationId = live.turn.conversationId;
    const session: AssistantTurnSession = {
      conversationId,
      get callId() {
        return live.toolCallId;
      },
      get turnId() {
        return live.turn.id;
      },
      get sourceMessage() {
        return live.sourceMessage;
      },
      get context() {
        return live.sourceMessage?.context ?? null;
      },
      signal: live.controller.signal,
      assertCurrent: () => {
        if (
          live.controller.signal.aborted ||
          live.generation !== live.turn.generation
        ) {
          throw new AssistantToolError(
            "refused",
            "The turn was stopped; nothing more was done.",
          );
        }
      },
      now: this.now,
      createId: this.createId,
      handles: this.handleStoreFor(conversationId),
      readPageChars: readPageCharacters(this.contextMaxChars(handle)),
      ...turnResultSetTools.call(this, conversationId),
      ...turnChangeTools.call(this, live, conversationId),
      ...turnPlanTools.call(this, conversationId),
      ...turnProgressTools.call(this, live, conversationId),
      ...turnNavigationTools.call(this, live, conversationId, () => session),
      visionAvailable: handle.capabilities.images,
      ...turnBrowserTools.call(this, live, conversationId, () => session),
    };
    return session;
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "contextMaxChars"
    | "createId"
    | "emit"
    | "handleStoreFor"
    | "isTabTakenBack"
    | "linkedQuestions"
    | "loadedCommandsPromise"
    | "log"
    | "navigationRequests"
    | "now"
    | "ports"
    | "profileReadDone"
    | "recordTabTakenBack"
    | "releaseLease"
    | "repository"
    | "resolveHostPorts"
    | "savePlan"
    | "searchConversation"
    | "service"
    | "syncChangeCard"
    | "watch"
  >
>;

export function turnPlanTools(
  this: Pick<SessionHostContext, "repository" | "savePlan">,
  conversationId: string,
): Pick<AssistantTurnSession, "grants" | "plans"> {
  return {
    grants: {
      list: () => this.repository.listGrants(conversationId),
      save: (grant) => this.repository.upsertGrant(grant),
    },
    plans: {
      active: async () =>
        (
          await this.repository.listPlans({
            conversationId,
            status: "active",
          })
        )[0] ?? null,
      save: (plan) => this.savePlan(plan),
    },
  };
}

export function turnResultSetTools(
  this: Pick<SessionHostContext, "createId" | "now" | "repository">,
  conversationId: string,
): Pick<
  AssistantTurnSession,
  "createResultSet" | "getResultSet" | "listResultSets" | "saveResultSet"
> {
  return {
    createResultSet: async (input) => {
      const resultSet: AssistantResultSet = {
        id: this.createId("result_set"),
        conversationId,
        kind: input.kind,
        label: input.label.slice(0, 200),
        itemIds: [...input.itemIds].slice(0, 3000),
        source: input.source,
        coverage: input.coverage ?? null,
        pageItems: [...(input.pageItems ?? [])].slice(0, 500),
        pageUrl: input.pageUrl ?? null,
        createdAt: this.now(),
      };
      await this.repository.upsertResultSet(resultSet);
      return resultSet;
    },
    getResultSet: async (id) => {
      const found = await this.repository.getResultSet(id);
      return found && found.conversationId === conversationId ? found : null;
    },
    listResultSets: () => this.repository.listResultSets(conversationId),
    saveResultSet: (resultSet) => this.repository.upsertResultSet(resultSet),
  };
}
