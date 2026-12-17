import { readAssistantLiveWork, type AssistantLiveWork } from "./work-state";
import { buildChangePreview } from "./change-diff";
import { createHash, randomUUID } from "node:crypto";


import {
  createTokenCalibrator,
  createContextParts,
  estimateJsonTokens,
  estimateTokens,
  runConversationTurn,
  type AgentLoopMessage,
  type ConversationModel,
  type ConversationTurnEvent,
  type TokenCalibrator,
  withStatusArgument,
} from "@nestor/agent-runtime";
import {
  matchesJobFinderNavigationSearch,
  AssistantNavigationAcknowledgmentSchema,
  type AssistantNavigationAcknowledgment,
  type AssistantNavigationDisplay,
  AssistantContextReferenceSchema,
  AssistantSendMessageInputSchema,
  type AssistantActivity,
  type AssistantAnswerQuestionInput,
  type AssistantCardReview,
  type AssistantChangeReceipt,
  type AssistantConversation,
  type AssistantConversationList,
  type AssistantConversationView,
  type AssistantEvent,
  type AssistantEventPayload,
  type AssistantMentionCandidate,
  type AssistantMessage,
  type AssistantMessagePart,
  type AssistantReadConversationInput,
  type AssistantReplayEventsInput,
  type AssistantReplayEventsResult,
  type AssistantResolveProposalInput,
  type AssistantResultSet,
  type AssistantRunRef,
  type AssistantSendMessageInput,
  type AssistantSendMessageResult,
  type AssistantStatus,
  type AssistantTaskPlan,
  type AssistantTurn,
  type AssistantUndoChangeResult,
  type ProfileCopilotPatchOperation,
} from "@nestor/contracts";
import type { AssistantRepository } from "@nestor/db";

import type { AssistantWorkspaceCommands } from "./workspace-commands";
import {
  assembleModelInput,
  AssistantContextOverflowError,
} from "./context-assembly";
import { createHandleStore } from "./handle-store";
import type { AssistantBrowserLease, AssistantHostPorts } from "./ports";
import type * as AssistantPrompt from "./prompt";
import { readRunStatus } from "./run-watch";
import { closeStoppedTurn } from "./turn-closure";
import {
  AssistantToolError,
  assistantModelToolDefinition,
  readPageCharacters,
  toConversationTool,
  type AssistantHandleStore,
  type AssistantToolDefinition,
  type AssistantToolOutputs,
  type AssistantTurnSession,
  assistantToolGroupValues,
} from "./tool-kit";
import type { AssistantCatalogMode } from "./tools";
import { describeModelFailure } from "./assistant-model-failure";
import {
  captureLinkedNeed,
  rememberedAnswerFor,
  type LinkedNeedSnapshot,
} from "./remembered-need-lookup";

/**
 * The assistant session host (ADR 0037).
 *
 * The main process owns every conversation: navigating, hiding the sidebar
 * or reloading the renderer never ends a running turn. The renderer sends
 * typed commands and replays events from a sequence cursor. One turn runs
 * per conversation; messages sent meanwhile are read at the next tool
 * boundary. Stop aborts the model call, cancels running tools through their
 * own signals, fences later writes and reaches the runs the turn started.
 */

export interface AssistantModelHandle {
  name: string;
  scripted: boolean;
  capabilities: {
    contextWindowTokens: number;
    reservedOutputTokens: number;
    images: boolean;
  };
  createModel(conversationId: string): ConversationModel;
  /** A separate call with tools off, for compaction summaries. */
  summarize:
    | ((conversationId: string, prompt: string) => Promise<string>)
    | null;
}

export type AssistantModelResolution =
  | { kind: "ready"; handle: AssistantModelHandle }
  | { kind: "unavailable"; detail: string };

export interface AssistantSessionHostOptions {
  repository: AssistantRepository;
  service: AssistantWorkspaceCommands;
  ports: AssistantHostPorts;
  resolveModel: () => AssistantModelResolution;
  publish: (event: AssistantEvent) => void;
  now?: () => string;
  createId?: (prefix: string) => string;
  catalogMode?: AssistantCatalogMode;
  /** Quiet time before a truthful "still waiting" status appears. */
  stallAfterMs?: number;
  /** Forces a small prompt budget (tests, fault injection). */
  budgetOverrideTokens?: number | null;
  /** How often watched background runs are checked while any exist. */
  watchIntervalMs?: number;
  log?: (message: string, detail?: unknown) => void;
}

interface LiveTurn {
  toolCallId?: string;
  turn: AssistantTurn;
  controller: AbortController;
  generation: number;
  replyMessageId: string;
  draftText: string;
  attempt: number;
  activity: AssistantActivity | null;
  lastSignalAt: number;
  stallTimer: ReturnType<typeof setInterval> | null;
  stallShown: boolean;
  modelCallInFlight: boolean;
  lease: AssistantBrowserLease | null;
  focusedApplicationResultId?: string | undefined;
  sourceMessage: AssistantMessage | null;
  outputs: AssistantToolOutputs;
  lastPersistedDraftAt: number;
  runsStarted: AssistantRunRef[];
}

interface RunWatch {
  conversationId: string;
  run: AssistantRunRef;
  note: string;
  operationId: string;
  sourceMessageId: string | null;
  startedAt: string;
  /**
   * False when the chat only follows a run the person started elsewhere:
   * Stop and deleting the chat end the follow-up and leave the run alone.
   */
  owned: boolean;
  /** Set for a run that is resuming after a pause (see watchRun). */
  resumedAt?: number;
  seenWorking?: boolean;
  /** A reported person-owned handoff remains quiet until this run changes. */
  reportedHandoff?: { key: string; resultKey: string | undefined };
  /** Milestone keys already posted to chat so progress never spams. */
  emittedMilestones?: Set<string>;
  /** Last live activity label emitted for this watch while idle. */
  lastActivityLabel?: string;
}

/** How long one turn's model steps reuse a read of running work. */
const LIVE_WORK_REUSE_MS = 3_000;

/** How long a resumed run may look ended before its end is believed. */
const RESUME_GRACE_MS = 30_000;

function runWatchKey(
  conversationId: string,
  run: Pick<AssistantRunRef, "kind" | "id">,
): string {
  const kind = run.kind === "apply_run" ? "application" : run.kind;
  return `${conversationId}:${kind}:${run.id}`;
}
const EVENT_KEEP_LAST = 2_000;

/** A change card's title: the first sentence, kept short. */
export function shortChangeTitle(summary: string): string {
  const first = summary.split(/(?<=[.!?])\s/u)[0]?.trim() ?? summary;
  return first.length > 90 ? `${first.slice(0, 87).trimEnd()}…` : first;
}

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

function hashArguments(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function textOf(message: AssistantMessage): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length > 60
    ? `${clean.slice(0, 57).trimEnd()}…`
    : clean || "New chat";
}

export class AssistantSessionHost {
  private readonly resolvingProposals = new Map<
    string,
    Promise<AssistantMessage>
  >();
  private readonly navigationRequests = new Map<
    string,
    {
      conversationId: string;
      resolve: (display: AssistantNavigationDisplay) => void;
    }
  >();

  acknowledgeNavigation(input: AssistantNavigationAcknowledgment): void {
    const ack = AssistantNavigationAcknowledgmentSchema.parse(input);
    const pending = this.navigationRequests.get(ack.navigationRequestId);
    if (pending?.conversationId === ack.conversationId) pending.resolve(ack);
  }

  private readonly repository: AssistantRepository;
  private readonly service: AssistantWorkspaceCommands;
  private readonly ports: AssistantHostPorts;
  private loadedCommandsPromise: Promise<
    readonly AssistantToolDefinition[]
  > | null = null;
  private readonly options: AssistantSessionHostOptions;
  private readonly live = new Map<string, LiveTurn>();
  private readonly watches = new Map<string, RunWatch>();
  private watchCheckInFlight: Promise<void> | null = null;
  private watchCheckQueued = false;
  private readonly handles = new Map<string, AssistantHandleStore>();
  private readonly calibrators = new Map<string, TokenCalibrator>();
  private readonly contextParts = new Map<
    string,
    ReturnType<typeof createContextParts>
  >();
  private readonly profileReadDone = new Set<string>();
  private generationCounter = 0;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private watchCheckPending = false;
  /** Update-driven watch checks wait until then; see `checkWatches`. */
  private watchCheckRestUntil = 0;
  /** Chat questions tied to a Needs you step, by conversation and question. */
  private readonly linkedQuestions = new Map<
    string,
    {
      conversationId: string;
      questionId: string;
      requestId: string;
      /** The Needs you question it stands for, read when it was asked. */
      need: Promise<LinkedNeedSnapshot | null> | undefined;
    }
  >();
  private questionSyncPending = false;
  /** Notes for the model's next turn about questions settled elsewhere. */
  private readonly answeredElsewhere = new Map<string, string[]>();
  private readonly liveWorkCache = new Map<
    string,
    { at: number; value: Promise<AssistantLiveWork> }
  >();
  private closed = false;
  private readonly now: () => string;
  private readonly createId: (prefix: string) => string;

  constructor(options: AssistantSessionHostOptions) {
    this.options = options;
    this.repository = options.repository;
    this.service = options.service;
    this.ports = options.ports;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId =
      options.createId ??
      ((prefix) =>
        `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`);
  }

  private async resolveHostPorts(): Promise<AssistantHostPorts> {
    if (this.ports.commands || !this.ports.loadCommands) return this.ports;
    this.loadedCommandsPromise ??= this.ports.loadCommands().catch((error) => {
      this.loadedCommandsPromise = null;
      throw error;
    });
    const commands = await this.loadedCommandsPromise;
    return { ...this.ports, commands };
  }

  // ---------------------------------------------------------------------------
  // Status, conversations
  // ---------------------------------------------------------------------------

  getStatus(): AssistantStatus {
    const resolution = this.options.resolveModel();
    return resolution.kind === "ready"
      ? {
          available: true,
          detail: null,
          model: resolution.handle.name,
          scripted: resolution.handle.scripted,
        }
      : {
          available: false,
          detail: resolution.detail,
          model: null,
          scripted: false,
        };
  }

  async listConversations(): Promise<AssistantConversationList> {
    const conversations = await this.repository.listConversations();
    return {
      conversations,
      currentConversationId: await this.repository.getCurrentConversationId(),
    };
  }

  async createConversation(): Promise<AssistantConversation> {
    const now = this.now();
    const conversation: AssistantConversation = {
      id: this.createId("assistant_conversation"),
      title: "New chat",
      status: "active",
      source: "assistant",
      jobId: null,
      createdAt: now,
      updatedAt: now,
      lastMessageAt: null,
      messageCount: 0,
    };
    await this.repository.upsertConversation(conversation);
    await this.repository.setCurrentConversationId(conversation.id);
    await this.emit(conversation.id, null, {
      type: "conversation_updated",
      conversation,
    });
    return conversation;
  }

  async selectConversation(conversationId: string): Promise<void> {
    const conversation = await this.repository.getConversation(conversationId);
    if (!conversation) throw new Error("That conversation no longer exists.");
    await this.repository.setCurrentConversationId(conversationId);
    // Live-only selection notice (sequence: 0): notifies mounted sidebars to
    // reload and paint the selected conversation without polluting event replay.
    await this.emit(
      conversationId,
      null,
      {
        type: "conversation_updated",
        conversation,
      },
      false,
    );
  }

  saveCardReview(input: AssistantCardReview): Promise<void> {
    return this.repository.saveCardReview(input);
  }

  async readConversation(
    input: AssistantReadConversationInput,
  ): Promise<AssistantConversationView> {
    const conversation = await this.repository.getConversation(
      input.conversationId,
    );
    if (!conversation) throw new Error("That conversation no longer exists.");
    const page = await this.repository.listMessages(input.conversationId, {
      beforeMessageId: input.beforeMessageId ?? null,
      limit: input.limit ?? 200,
    });
    const live = this.live.get(input.conversationId) ?? null;
    return {
      conversation,
      messages: page.messages,
      cardReviews: await this.repository.listCardReviews(
        input.conversationId,
        page.messages,
      ),
      hasOlderMessages: page.hasOlder,
      activeTurn: live?.turn ?? null,
      activity: live
        ? live.activity
        : this.activeWatchActivity(input.conversationId),
      draftText: live?.draftText || null,
      plans: await this.repository.listPlans({
        conversationId: input.conversationId,
        status: "active",
      }),
      lastSequence: await this.repository.getLastSequence(input.conversationId),
      pendingMessageIds: await this.repository.listPendingMessageIds(
        input.conversationId,
      ),
    };
  }

  async replayEvents(
    input: AssistantReplayEventsInput,
  ): Promise<AssistantReplayEventsResult> {
    const events = await this.repository.listEvents(
      input.conversationId,
      input.afterSequence,
      1_000,
    );
    const lastSequence = await this.repository.getLastSequence(
      input.conversationId,
    );
    const reset =
      events.length > 0 && events[0]!.sequence > input.afterSequence + 1;
    return { events: reset ? [] : events, lastSequence, reset };
  }

  async deleteConversation(conversationId: string): Promise<void> {
    // Stop cancels the runs this chat started and ends what it only follows.
    await this.stop(conversationId, "The conversation was deleted.");
    for (const lease of await this.repository.listLeases({
      conversationId,
      status: "active",
    })) {
      await this.repository.upsertLease({
        ...lease,
        status: "revoked",
        revokedReason: "conversation deleted",
      });
    }
    for (const grant of await this.repository.listGrants(conversationId)) {
      await this.repository.upsertGrant({
        ...grant,
        status: "revoked",
        updatedAt: this.now(),
      });
    }
    await this.repository.deleteConversation(conversationId);
    this.handles.delete(conversationId);
    this.contextParts.delete(conversationId);
    this.options.publish({
      conversationId,
      sequence: Number.MAX_SAFE_INTEGER,
      turnId: null,
      at: this.now(),
      payload: { type: "conversation_deleted" },
    });
  }

  // ---------------------------------------------------------------------------
  // Messages and turns
  // ---------------------------------------------------------------------------

  /**
   * Trusted ingress: only the IPC route for the app window calls this, so a
   * message here is one the person typed in the sidebar.
   */
  async sendMessage(
    rawInput: AssistantSendMessageInput,
  ): Promise<AssistantSendMessageResult> {
    const input = AssistantSendMessageInputSchema.parse(rawInput);
    let conversationId =
      input.conversationId ??
      (await this.repository.getCurrentConversationId());
    let conversation = conversationId
      ? await this.repository.getConversation(conversationId)
      : null;
    const archive = conversation?.status === "archived" ? conversation : null;
    if (!conversation || conversation.status === "archived") {
      conversation = await this.createConversation();
      conversationId = conversation.id;
      if (archive) await this.noteArchiveForNewChat(conversation.id, archive);
    }
    const id = conversation.id;
    const repeated = await this.repository.findMessageByClientId(
      id,
      input.clientMessageId,
    );
    if (repeated) {
      return {
        conversationId: id,
        message: repeated,
        steering: this.live.has(id),
        turnId: this.live.get(id)?.turn.id ?? null,
      };
    }
    const context = AssistantContextReferenceSchema.parse(input.context);
    const resultSetIds = await this.freezeContextLists(id, context);
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId: id,
      clientMessageId: input.clientMessageId,
      role: "user",
      origin: "sidebar",
      parts: [
        { type: "text", text: input.text },
        ...context.attachments.map((attachment) => ({
          type: "attachment" as const,
          attachment,
        })),
      ],
      turnId: null,
      context,
      contextResultSetIds: resultSetIds,
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation.lastMessageAt),
      updatedAt: null,
    };
    await this.repository.upsertMessage(message);
    await this.touchConversation(conversation, message, input.text);
    await this.emit(id, null, { type: "message_added", message });
    await this.repository.setCurrentConversationId(id);

    const live = this.live.get(id);
    if (live) {
      await this.repository.addPendingMessage(id, message.id);
      return {
        conversationId: id,
        message,
        steering: true,
        turnId: live.turn.id,
      };
    }
    const turn = await this.startTurn(id, message, "message");
    return {
      conversationId: id,
      message,
      steering: false,
      turnId: turn?.id ?? null,
    };
  }

  async answerQuestion(
    input: AssistantAnswerQuestionInput,
  ): Promise<AssistantSendMessageResult> {
    const page = await this.repository.listMessages(input.conversationId, {
      limit: 60,
    });
    let prompt: string | null = null;
    for (const message of page.messages) {
      const index = message.parts.findIndex(
        (part) =>
          part.type === "question" && part.questionId === input.questionId,
      );
      if (index < 0) continue;
      const part = message.parts[index]!;
      if (part.type !== "question") continue;
      prompt = part.prompt;
      const parts = [...message.parts];
      parts[index] = { ...part, status: "answered", answer: input.answer };
      const updated = { ...message, parts, updatedAt: this.now() };
      await this.repository.upsertMessage(updated);
      await this.emit(input.conversationId, null, {
        type: "message_updated",
        message: updated,
      });
    }
    return this.sendMessage({
      conversationId: input.conversationId,
      clientMessageId: input.clientMessageId,
      text: prompt
        ? `(Answer to "${prompt.slice(0, 200)}") ${input.answer}`
        : input.answer,
      context: input.context,
    });
  }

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
  }

  /**
   * Cancels the runs this conversation started and ends its follow-up of
   * runs the person started elsewhere (those carry on), then closes the
   * watch records, so recovery after a restart continues neither.
   */
  private async stopWatchedRuns(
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
  }

  private readPersonalState() {
    return this.ports.readPersonalState();
  }

  /**
   * Running work for the context block, whoever started it. Read fresh when
   * a message arrives; between model steps of one turn a few seconds' reuse
   * keeps every step from repeating the same reads.
   */
  private liveWork(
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
  }

  private async cancelRun(run: AssistantRunRef): Promise<void> {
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
          for (const row of rows) {
            if (["queued", "running", "submitting"].includes(row.state)) {
              await this.ports.executeAction?.("stop-application", {
                id: row.id,
              });
            }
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
  }

  private async startTurn(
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
  }

  private async executeTurn(live: LiveTurn, hostNote?: string): Promise<void> {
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
      import("./tools"),
      import("./mcp"),
      import("./prompt"),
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
    const catalogMode = this.options.catalogMode ?? "grouped";
    const loadedToolNames = new Set<string>();
    const catalogOptions = {
      commands: resolvedPorts.commands ?? [],
      mode: catalogMode,
      browserAvailable: Boolean(resolvedPorts.browser),
      screen: live.sourceMessage?.context?.screen ?? null,
      onLoadToolNames: (names: readonly string[]) => {
        for (const name of names) loadedToolNames.add(name);
      },
    };
    const allTools = buildAssistantToolCatalog({
      ...catalogOptions,
      loadedGroups: assistantToolGroupValues,
    });
    const mcp = await connectAssistantMcp(allTools, {
      service: this.service,
      ports: resolvedPorts,
      session,
    });
    const tools = mcp.tools.map((definition) =>
      this.withOperationRecord(
        toConversationTool(
          definition,
          { service: this.service, ports: resolvedPorts, session },
          live.outputs,
        ),
        live,
        definition.effect,
      ),
    );
    const calibrator = this.calibratorFor(conversationId);
    const systemPrompt = ASSISTANT_SYSTEM_PROMPT;
    const contextTime = this.now();
    const definitions = () =>
      buildAssistantToolCatalog({
        ...catalogOptions,
        loadedToolNames: [...loadedToolNames],
      }).map(assistantModelToolDefinition);
    let lastEstimate = 0;
    let recoverEmptyReply = false;
    let model = handle.createModel(conversationId);
    const contextParts =
      this.contextParts.get(conversationId) ?? createContextParts();
    this.contextParts.set(conversationId, contextParts);

    this.startStallWatch(live);
    let result: Awaited<ReturnType<typeof runConversationTurn>>;
    try {
      result = await runConversationTurn({
        contextParts,
        contextMaxChars: this.contextMaxChars(handle),
        model: {
          chatWithTools: async (messages, schemas, callOptions) => {
            const response = await model.chatWithTools(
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
          recoverEmptyReply = true;
          // A fresh provider cache key mirrors the successful new-chat path;
          // the canonical request, grants and current actions stay in this turn.
          model = handle.createModel(
            `${conversationId}:recovery:${live.turn.id}`,
          );
          this.log(
            "Empty Assistant response; retrying with completed tool history removed",
            {
              conversationId,
              estimatedInputTokens: lastEstimate,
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
            recoverEmptyReply,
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
          lastEstimate = estimateTokens(messages) + toolSchemaTokens;
          return messages;
        },
        onEvent: (event) =>
          this.onTurnEvent(live, event, calibrator, () => lastEstimate),
      });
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
      await this.finishTurn(live, {
        status: "failed",
        error: overflow ? error.message : "The assistant stopped unexpectedly.",
        replyParts: [
          {
            type: "notice",
            kind: "error",
            text: overflow
              ? error.message
              : "The assistant stopped unexpectedly. Your message is kept; send it again.",
          },
        ],
      });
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
      const waiting =
        result.ending === "stopped" &&
        result.stop?.reason === "waiting_for_person";
      const text =
        result.reply?.trim() ||
        (waiting
          ? ""
          : result.ending === "stopped"
            ? (result.stop?.reason ?? "")
            : "Done.");
      await this.finishTurn(live, {
        status: waiting ? "waiting_for_person" : "completed",
        error: null,
        usage,
        replyParts: text ? [{ type: "text", text }] : [],
      });
      return;
    }
    if (result.ending === "aborted" || result.ending === "superseded") {
      await this.finishTurn(live, {
        status: "stopped",
        error: null,
        usage,
        replyParts: [
          {
            type: "notice",
            kind: "stopped",
            text: "Stopped. Anything already saved stays saved.",
          },
        ],
      });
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
    await this.finishTurn(live, {
      status: "completed",
      error: null,
      usage,
      replyParts: [
        {
          type: "notice",
          kind: "error",
          text:
            result.ending === "timed_out"
              ? "This took too long and was stopped. What was done is kept; ask again to carry on."
              : "This ran into the safety limit on steps and was stopped. What was done is kept; ask again to carry on.",
        },
      ],
    });
  }

  private async buildOpeningMessage(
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
  }

  private async takeSteering(
    live: LiveTurn,
    buildContextBlock: typeof AssistantPrompt.buildContextBlock,
  ): Promise<string[]> {
    const conversationId = live.turn.conversationId;
    const ids = await this.repository.listPendingMessageIds(conversationId);
    if (ids.length === 0) return [];
    const texts: string[] = [];
    const taken: string[] = [];
    for (const id of ids) {
      const message = await this.repository.getMessage(id);
      if (!message) {
        taken.push(id);
        continue;
      }
      taken.push(id);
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
  }

  private async onTurnEvent(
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
          const last = live.activity?.label ?? null;
          await this.setActivity(live, {
            label: last
              ? `${last.replace(/…$/u, "")}: done. Working out the next step`.slice(
                  0,
                  200,
                )
              : turnActivityLabel(live.turn.trigger),
            toolName: null,
            startedAt: live.turn.startedAt,
          });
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
  }

  private async setActivity(
    live: LiveTurn,
    activity: AssistantActivity | null,
  ) {
    if (this.live.get(live.turn.conversationId) !== live) return;
    live.activity = activity;
    await this.emit(live.turn.conversationId, live.turn.id, {
      type: "activity",
      activity,
    });
  }

  private startStallWatch(live: LiveTurn): void {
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
  }

  private stopStallWatch(live: LiveTurn): void {
    if (live.stallTimer) clearInterval(live.stallTimer);
    live.stallTimer = null;
  }

  private async finishTurn(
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
    if (
      plan &&
      (outcome.status === "failed" || outcome.status === "stopped") &&
      plan.steps.some((step) => step.status === "running" && !step.run)
    ) {
      plan = {
        ...plan,
        steps: plan.steps.map((step) =>
          step.status === "running" && !step.run
            ? {
                ...step,
                status: outcome.status === "failed" ? "failed" : "cancelled",
              }
            : step,
        ),
        updatedAt: this.now(),
      };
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
      const pending =
        await this.repository.listPendingMessageIds(conversationId);
      if (pending.length > 0) {
        const first = await this.repository.getMessage(pending[0]!);
        await this.repository.removePendingMessages(conversationId, [
          pending[0]!,
        ]);
        if (first) {
          if (first.origin === "sidebar")
            await this.startTurn(conversationId, first, "message");
          else
            await this.startTurn(
              conversationId,
              null,
              "continuation",
              textOf(first),
            );
        }
      }
    } else {
      // A stop drops messages queued behind the stopped work; they stay visible.
      const pending =
        await this.repository.listPendingMessageIds(conversationId);
      await this.repository.removePendingMessages(conversationId, pending);
    }
  }

  private async appendNotice(
    conversationId: string,
    turnId: string | null,
    kind: "compacted" | "continued" | "interrupted",
    text: string,
  ): Promise<void> {
    const conversation = await this.repository.getConversation(conversationId);
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId,
      clientMessageId: null,
      role: "assistant",
      origin: "host",
      parts: [{ type: "notice", kind, text }],
      turnId,
      context: null,
      contextResultSetIds: [],
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation?.lastMessageAt ?? null),
      updatedAt: null,
    };
    await this.repository.upsertMessage(message);
    if (conversation) await this.touchConversation(conversation, message, null);
    await this.emit(conversationId, turnId, { type: "message_added", message });
  }

  // ---------------------------------------------------------------------------
  // Operations: every tool call has an id and a lifecycle
  // ---------------------------------------------------------------------------

  private withOperationRecord(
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
  }

  // ---------------------------------------------------------------------------
  // The per-turn session tools work through
  // ---------------------------------------------------------------------------

  private contextMaxChars(handle: AssistantModelHandle) {
    return Math.floor(
      (this.options.budgetOverrideTokens ??
        (handle.capabilities.contextWindowTokens -
          handle.capabilities.reservedOutputTokens) *
          0.8) * 3.6,
    );
  }

  private createTurnSession(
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
      recordChange: async (input) => {
        const receipt: AssistantChangeReceipt = {
          id: this.createId("assistant_receipt"),
          conversationId,
          messageId: live.replyMessageId,
          operationId: null,
          target: input.target,
          targetId: input.targetId,
          summary: input.summary,
          fieldLabels: [
            ...new Set(
              input.entries.map(
                (entry) => entry.label ?? entry.path.at(-1) ?? "value",
              ),
            ),
          ].slice(0, 60),
          entries: [...input.entries],
          ...(input.undoCommand ? { undoCommand: input.undoCommand } : {}),
          createdAt: this.now(),
          status: "applied",
          undoneAt: null,
          undoConflicts: [],
        };
        await this.repository.upsertChangeReceipt(receipt);
        const part: AssistantMessagePart = {
          type: "change",
          receiptId: receipt.id,
          target: receipt.target,
          targetId: receipt.targetId,
          summary: shortChangeTitle(receipt.summary),
          // A record added or removed says so on the card; "Changed" is only
          // for values edited in place.
          fields: [
            ...new Set(
              input.entries.map((entry) => {
                const label = entry.label ?? entry.path.at(-1) ?? "value";
                return (
                  entry.kind === "insert"
                    ? `Added ${label}`
                    : entry.kind === "remove"
                      ? `Removed ${label}`
                      : label
                ).slice(0, 160);
              }),
            ),
          ].slice(0, 40),
          preview: buildChangePreview(input.entries),
          status: "applied",
          unsaved: false,
        };
        return { receipt, part };
      },
      getReceipt: async (id) => {
        const receipt = await this.repository.getChangeReceipt(id);
        return receipt && receipt.conversationId === conversationId
          ? receipt
          : null;
      },
      listReceipts: () => this.repository.listChangeReceipts(conversationId),
      saveReceipt: async (receipt) => {
        await this.repository.upsertChangeReceipt(receipt);
        // A card made earlier in this same turn is not stored yet.
        live.outputs.parts = live.outputs.parts.map((part) =>
          (part.type === "change" || part.type === "added_sources") &&
          part.receiptId === receipt.id
            ? { ...part, status: receipt.status }
            : part,
        );
        // The change card follows its receipt, whether the undo came from
        // the card or from the conversation ("undo that").
        await this.syncChangeCard(receipt);
      },
      createProposal: async (input) => {
        const proposal = {
          ...input,
          id: this.createId("assistant_proposal"),
          conversationId,
          messageId: live.replyMessageId,
          status: "pending" as const,
          createdAt: this.now(),
          resolvedAt: null,
        };
        await this.repository.upsertProposal(proposal);
        const part: AssistantMessagePart = {
          type: "proposal",
          proposalId: proposal.id,
          kind: proposal.kind,
          summary: proposal.summary,
          status: "pending",
          targetId: proposal.targetId,
          items: proposal.items.map((item) => ({
            id: item.id,
            label: item.label,
            detail: item.detail ?? null,
          })),
          source: {
            store: "assistant",
            legacyMessageId: null,
            patchGroupIds: [],
          },
        };
        return { proposal, part };
      },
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
      watchRun: async (run, note, options) => {
        const follow = options?.follow === true;
        // Stop cancels what this turn started, never what it only follows.
        if (!follow) live.runsStarted.push(run);
        await this.watch({
          conversationId,
          run,
          note,
          sourceMessageId: live.sourceMessage?.id ?? null,
          turnId: live.turn.id,
          resumed: options?.resumed === true,
          follow,
        });
      },
      askQuestion: async (prompt, options, needsYouRequestId) => {
        const cleanOptions = options.slice(0, 8);
        const normalizedRequestId = needsYouRequestId?.trim() || null;
        const normalizedPrompt = prompt
          .replace(/\s+/gu, " ")
          .trim()
          .toLowerCase();
        const optionsSignature = JSON.stringify(cleanOptions);
        const matchesQuestion = (
          part: AssistantMessagePart,
        ): part is Extract<AssistantMessagePart, { type: "question" }> => {
          if (part.type !== "question" || part.status !== "open") return false;
          if (
            normalizedRequestId &&
            part.needsYouRequestId?.trim() === normalizedRequestId
          ) {
            return true;
          }
          return (
            part.prompt.replace(/\s+/gu, " ").trim().toLowerCase() ===
              normalizedPrompt &&
            JSON.stringify(part.options) === optionsSignature
          );
        };
        const existingInTurn = live.outputs.parts.find(matchesQuestion);
        if (existingInTurn) return existingInTurn.questionId;
        const recent = await this.repository.listMessages(conversationId, {
          limit: 40,
        });
        for (let i = recent.messages.length - 1; i >= 0; i -= 1) {
          const message = recent.messages[i]!;
          if (message.role !== "assistant") continue;
          const existing = message.parts.find(matchesQuestion);
          if (existing) return existing.questionId;
        }
        const questionId = this.createId("assistant_question");
        live.outputs.parts.push({
          type: "question",
          questionId,
          prompt,
          options: cleanOptions,
          status: "open",
          answer: null,
          needsYouRequestId: normalizedRequestId,
        });
        if (normalizedRequestId) {
          const needId = Number(normalizedRequestId);
          const askedAt = this.now();
          this.linkedQuestions.set(`${conversationId}:${questionId}`, {
            conversationId,
            questionId,
            requestId: normalizedRequestId,
            // Once answered the step is gone; keep its exact identity, scope
            // and pre-existing saved-answer baseline so we only report an
            // answer that was actually saved for this settled question.
            need:
              Number.isSafeInteger(needId) && needId > 0
                ? captureLinkedNeed(this.ports, needId, askedAt)
                : undefined,
          });
        }
        return questionId;
      },
      reportProgress: async (text) => {
        await this.emit(conversationId, live.turn.id, {
          type: "progress",
          text,
        });
      },
      reportGap: async (text) => {
        this.log(`Assistant capability gap: ${text}`);
        await this.repository.upsertOperation({
          id: this.createId("assistant_gap"),
          conversationId,
          turnId: live.turn.id,
          toolName: "report_missing_capability",
          argumentsHash: hashArguments(text),
          status: "committed",
          resultSummary: text.slice(0, 2_000),
          receiptId: null,
          run: null,
          startedAt: this.now(),
          endedAt: this.now(),
        });
      },
      searchConversation: (query, limit) =>
        this.searchConversation(conversationId, query, limit),
      firstProfileRead: () => {
        if (this.profileReadDone.has(conversationId))
          return Promise.resolve(false);
        this.profileReadDone.add(conversationId);
        return Promise.resolve(true);
      },
      openInApp: async (route) => {
        session.assertCurrent();
        await this.ports.prepareAppNavigation?.();
        session.assertCurrent();
        const navigationRequestId = randomUUID();
        let resolve!: (display: AssistantNavigationDisplay) => void;
        const displayed = new Promise<AssistantNavigationDisplay>((done) => {
          resolve = done;
        });
        const unverified: AssistantNavigationDisplay = {
          displayedRoute: null,
          section: null,
          overlay: "none",
          status: "blocked",
          reason: "The displayed destination was not acknowledged.",
        };
        const timeout = setTimeout(() => resolve(unverified), 4_000);
        const stopped = () =>
          resolve({
            ...unverified,
            reason: "Navigation stopped before it was acknowledged.",
          });
        session.signal?.addEventListener("abort", stopped, { once: true });
        this.navigationRequests.set(navigationRequestId, {
          conversationId,
          resolve,
        });
        try {
          await this.emit(conversationId, live.turn.id, {
            type: "open_route",
            route,
            navigationRequestId,
          });
          const result = await displayed;
          const expected = new URL(route, "https://nestor.local");
          const actual = result.displayedRoute
            ? new URL(result.displayedRoute, "https://nestor.local")
            : null;
          const matches =
            actual?.pathname === expected.pathname &&
            (!expected.hash || actual.hash === expected.hash) &&
            matchesJobFinderNavigationSearch(expected, actual);
          const section =
            (expected.pathname === "/job-finder/settings"
              ? expected.hash.slice(1) || null
              : expected.searchParams.get("section")) ??
            (expected.searchParams.get("view") === "tracker"
              ? "tracker"
              : null);
          if (
            result.status === "displayed" &&
            (!matches ||
              result.overlay !== "none" ||
              (section && result.section !== section))
          )
            return {
              ...result,
              status: "blocked",
              reason: "The requested destination is not visible.",
            };
          return result;
        } finally {
          clearTimeout(timeout);
          session.signal?.removeEventListener("abort", stopped);
          this.navigationRequests.delete(navigationRequestId);
        }
      },
      visionAvailable: handle.capabilities.images,
      releaseBrowserLease: async () => {
        delete live.focusedApplicationResultId;
        await this.releaseLease(live, "Reviewing your send instruction");
      },
      browserLease: async (options) => {
        const applicationResultId = options?.newTab
          ? undefined
          : (options?.applicationResultId ?? live.focusedApplicationResultId);
        const tabId = options?.newTab
          ? null
          : (options?.tabId ??
            live.sourceMessage?.context?.browser?.tabId ??
            null);
        if (
          live.lease &&
          !live.lease.revoked.aborted &&
          !options?.newTab &&
          (!options?.tabId || live.lease.tabId === options.tabId) &&
          (!applicationResultId ||
            live.lease.applicationResultId === applicationResultId)
        )
          return live.lease;
        // A tab the person took back stays theirs until they send a new
        // message; neither this turn nor its continuations lease it again
        // (ADR 0038).
        const takenBack =
          (live.lease?.revoked.aborted === true &&
            /took this tab back/iu.test(
              String(live.lease.revoked.reason ?? ""),
            )) ||
          this.isTabTakenBack(conversationId, tabId, live.sourceMessage?.id);
        if (takenBack) {
          throw new AssistantToolError(
            "refused",
            "You took this tab back. Stop using the browser for this request. Begin your reply with: You took this tab back, so I stopped there. Then report only what you finished; they can ask again in a new message.",
          );
        }
        if (!this.ports.browser) {
          throw new AssistantToolError(
            "refused",
            "The browser is not available here.",
          );
        }
        await this.releaseLease(live, "Switching browser tabs");
        session.assertCurrent();
        const lease = await this.ports.browser.lease({
          tabId,
          ...(applicationResultId ? { applicationResultId } : {}),
          // The edit already happened; its tracker note is best-effort, so a
          // job with no tracker row yet does not turn the edit into an error.
          onApplicationChange: async (recordId, field) => {
            try {
              const application = await this.ports.readCommand(
                "get_application_details",
                { id: Number(recordId) },
              );
              const resolvedPorts = await this.resolveHostPorts();
              const command = resolvedPorts.commands?.find(
                (command) => command.name === "add_event",
              );
              if (application && command)
                await command.execute(
                  {
                    jobId: application.application.jobId,
                    kind: "note",
                    title: "Prepared form edited",
                    body: `Assistant changed ${field.slice(0, 160)} in the prepared form. Nothing was sent.`,
                  },
                  { service: this.service, ports: resolvedPorts, session },
                );
            } catch (error) {
              this.log("Could not note a prepared-form edit", error);
            }
            this.ports.publishWorkspaceUpdate();
          },
          conversationId,
          turnId: live.turn.id,
          signal: session.signal,
          openUrl: options?.openUrl ?? null,
        });
        try {
          session.assertCurrent();
        } catch (error) {
          await lease.release("The turn stopped");
          throw error;
        }
        live.lease = lease;
        live.focusedApplicationResultId = lease.applicationResultId;
        await this.repository.upsertLease({
          id: lease.leaseId,
          conversationId,
          turnId: live.turn.id,
          tabId: lease.tabId,
          generation: live.generation,
          documentUrl: lease.currentUrl().slice(0, 2000),
          childTabIds: [],
          status: "active",
          revokedReason: null,
          createdAt: this.now(),
        });
        lease.revoked.addEventListener(
          "abort",
          () => {
            // Only the person's own click or key counts as taking it back.
            if (
              /took this tab back/iu.test(String(lease.revoked.reason ?? ""))
            ) {
              this.recordTabTakenBack(
                conversationId,
                lease.tabId,
                live.sourceMessage?.id ?? null,
              );
            }
            void this.repository.upsertLease({
              id: lease.leaseId,
              conversationId,
              turnId: live.turn.id,
              tabId: lease.tabId,
              generation: live.generation,
              documentUrl: lease.currentUrl().slice(0, 2000),
              childTabIds: lease.childTabIds().slice(0, 8),
              status: "revoked",
              revokedReason: String(lease.revoked.reason ?? "revoked").slice(
                0,
                400,
              ),
              createdAt: this.now(),
            });
          },
          { once: true },
        );
        return lease;
      },
    };
    return session;
  }

  /** Hands the tab back at the end of a turn and records that it was. */
  private async releaseLease(live: LiveTurn, reason: string): Promise<void> {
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
  }

  private async savePlan(plan: AssistantTaskPlan): Promise<void> {
    await this.repository.upsertPlan(plan);
    await this.emit(plan.conversationId, null, { type: "plan_updated", plan });
  }

  // ---------------------------------------------------------------------------
  // Background runs: continue the conversation when they end
  // ---------------------------------------------------------------------------

  private async watch(input: {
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
  }

  /** Saves a watch's ownership and last reported step on its record. */
  private async saveWatchRun(watch: RunWatch): Promise<void> {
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
  }

  private ensureWatchTimer(): void {
    if (this.watchTimer || this.closed) return;
    this.watchTimer = setInterval(() => {
      void this.checkWatches();
    }, this.options.watchIntervalMs ?? 4_000);
  }

  /** Returns a live activity line for an active background watch when no turn is running. */
  private activeWatchActivity(conversationId: string): AssistantActivity | null {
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
  }

  /** Clears the activity line once nothing runs in this conversation. */
  private async clearIdleActivity(conversationId: string): Promise<void> {
    if (this.live.has(conversationId) || this.closed) return;
    await this.emit(conversationId, null, {
      type: "activity",
      activity: this.activeWatchActivity(conversationId),
    });
  }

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
  }

  /**
   * A question the chat asked about a Needs you step closes when that step
   * is settled anywhere else (the Needs you screen, the page itself), so
   * the chat never shows as open what the record says is done. The model is
   * told on its next turn.
   */
  async closeQuestionsAnsweredElsewhere(): Promise<void> {
    if (this.linkedQuestions.size === 0) return;
    for (const [key, link] of [...this.linkedQuestions]) {
      const id = Number(link.requestId);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      try {
        if (await this.ports.readCommand("get_need", { id })) continue;
      } catch {
        continue;
      }
      this.linkedQuestions.delete(key);
      const how = "The Needs you step is no longer waiting.";
      const kept = await rememberedAnswerFor(this.ports, await link.need);
      const page = await this.repository.listMessages(link.conversationId, {
        limit: 60,
      });
      for (const message of page.messages) {
        const index = message.parts.findIndex(
          (part) =>
            part.type === "question" &&
            part.questionId === link.questionId &&
            part.status === "open",
        );
        if (index < 0) continue;
        const part = message.parts[index]!;
        if (part.type !== "question") continue;
        const parts = [...message.parts];
        parts[index] = { ...part, status: "answered", answer: how };
        const updated = { ...message, parts, updatedAt: this.now() };
        await this.repository.upsertMessage(updated);
        await this.emit(link.conversationId, null, {
          type: "message_updated",
          message: updated,
        });
        const notes = this.answeredElsewhere.get(link.conversationId) ?? [];
        notes.push(
          `Your question "${part.prompt.slice(0, 160)}" is closed: ${how}${kept ? ` The person's answer is remembered for future forms: "${kept}" (list_form_answers has it).` : ""} Check the application's current state before saying it waits on anything.`,
        );
        this.answeredElsewhere.set(link.conversationId, notes);
      }
    }
  }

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
  }

  private async checkWatchesOnce(): Promise<void> {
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
        if (status.liveActivity) {
          const nextLabel = status.liveActivity.slice(0, 200);
          if (watch.lastActivityLabel !== nextLabel) {
            watch.lastActivityLabel = nextLabel;
            if (!this.live.has(watch.conversationId) && !this.closed) {
              await this.emit(
                watch.conversationId,
                null,
                {
                  type: "activity",
                  activity: {
                    label: nextLabel,
                    toolName: "watch_run",
                    startedAt: watch.startedAt,
                  },
                },
                false,
              );
            }
          }
        } else if (watch.lastActivityLabel !== undefined) {
          delete watch.lastActivityLabel;
          await this.clearIdleActivity(watch.conversationId);
        }
        if (status.milestone) {
          watch.emittedMilestones ??= new Set();
          if (!watch.emittedMilestones.has(status.milestone.key)) {
            watch.emittedMilestones.add(status.milestone.key);
            await this.appendNotice(
              watch.conversationId,
              null,
              "continued",
              status.milestone.text,
            );
          }
        }
        continue;
      }
      if (
        watch.reportedHandoff &&
        !watch.seenWorking &&
        (status.pendingHandoffKey === watch.reportedHandoff.key ||
          (!status.pendingHandoffKey &&
            status.resultKey === watch.reportedHandoff.resultKey))
      ) {
        if (watch.lastActivityLabel !== undefined) {
          delete watch.lastActivityLabel;
          await this.clearIdleActivity(watch.conversationId);
        }
        continue;
      }
      if (
        watch.resumedAt !== undefined &&
        !watch.seenWorking &&
        !watch.reportedHandoff &&
        Date.now() - watch.resumedAt < RESUME_GRACE_MS
      ) {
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
  }

  private async continueAfterRun(
    watch: RunWatch,
    summary: string,
    details: unknown,
    options?: { hasPendingHandoff?: boolean },
  ): Promise<void> {
    const conversation = await this.repository.getConversation(
      watch.conversationId,
    );
    if (!conversation) return;
    const plans = await this.repository.listPlans({
      conversationId: watch.conversationId,
      status: "active",
    });
    // A live instruction that covers this run's jobs is still the person's
    // standing request: an authorized send carries on without a nudge.
    const runJobs = new Set(watch.run.jobIds);
    const covering = (
      await this.repository.listGrants(watch.conversationId)
    ).filter(
      (grant) =>
        (grant.status === "active" || grant.status === "narrowed") &&
        grant.jobIds.some((jobId) => runJobs.size === 0 || runJobs.has(jobId)),
    );
    const instructionLine =
      covering.length > 0
        ? `The person's recorded instructions still in force: ${covering
            .map(
              (grant) =>
                `${grant.action.replaceAll("_", " ")} for ${grant.jobIds.join(", ")} (grant ${grant.id})`,
            )
            .join(
              "; ",
            )}. Carry on with what they ask for the jobs above (for example, send what is prepared and covered by a send instruction) until it is done or a step needs the person; don't ask again for what they already asked.`
        : null;
    const hasBatchNeedsYou =
      watch.run.kind === "apply_batch" &&
      typeof details === "object" &&
      details !== null &&
      "counts" in details &&
      typeof (details as { counts?: { needsYou?: unknown } }).counts
        ?.needsYou === "number" &&
      ((details as { counts: { needsYou: number } }).counts.needsYou ?? 0) > 0;
    const handoffInstruction =
      options?.hasPendingHandoff || hasBatchNeedsYou
        ? "Present each waiting role/question with ask_person, passing its exact options and needsYouRequestId. If multiple waiting roles need a decision in this turn, pass all of them in ask_person's questions array so every waiting role gets its own inline action card — never bundle a second waiting role as plain trailing text without action buttons, and never repeat a question card already open earlier in this chat."
        : null;
    const note = [
      `${watch.note}: ${summary}`,
      details ? `Details: ${JSON.stringify(details).slice(0, 6_000)}` : null,
      instructionLine,
      handoffInstruction,
      plans.length > 0
        ? "Carry on with the checklist: do the next steps the person already asked for, then report."
        : instructionLine
          ? "Then tell the person what came of it in a few words, naming the site each application used."
          : "Tell the person what came of it in a few words.",
    ]
      .filter(Boolean)
      .join("\n");
    const message: AssistantMessage = {
      id: this.createId("assistant_message"),
      conversationId: watch.conversationId,
      clientMessageId: null,
      role: "user",
      origin: "host",
      parts: [{ type: "text", text: note }],
      turnId: null,
      context: null,
      contextResultSetIds: [],
      migratedFrom: null,
      createdAt: this.monotonicNow(conversation.lastMessageAt),
      updatedAt: null,
    };
    // Kept for the record and for steering, not shown as the person's words.
    await this.repository.upsertMessage(message);
    if (!options?.hasPendingHandoff) {
      await this.appendNotice(
        watch.conversationId,
        null,
        "continued",
        `${summary}`,
      );
    }
    if (this.live.has(watch.conversationId)) {
      await this.repository.addPendingMessage(watch.conversationId, message.id);
      return;
    }
    // A continuation acts on the person's earlier instruction, so its grants
    // and context come from that message.
    const sourceMessage = watch.sourceMessageId
      ? await this.repository.getMessage(watch.sourceMessageId)
      : null;
    await this.startTurn(
      watch.conversationId,
      sourceMessage?.origin === "sidebar" ? sourceMessage : null,
      "continuation",
      note,
    );
  }

  // ---------------------------------------------------------------------------
  // Proposals and undo
  // ---------------------------------------------------------------------------

  resolveProposal(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage> {
    const key = `${input.conversationId}:${input.proposalId}`;
    const existing = this.resolvingProposals.get(key);
    if (existing) return existing;
    const work = this.resolveProposalOnce(input);
    this.resolvingProposals.set(key, work);
    void work
      .finally(() => this.resolvingProposals.delete(key))
      .catch(() => undefined);
    return work;
  }

  private async resolveProposalOnce(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage> {
    let afterConfirmation: (() => Promise<unknown>) | null = null;
    const message = await this.repository.getMessage(input.messageId);
    if (!message || message.conversationId !== input.conversationId) {
      throw new Error("That message is gone.");
    }
    const index = message.parts.findIndex(
      (part) =>
        part.type === "proposal" && part.proposalId === input.proposalId,
    );
    const part = message.parts[index];
    if (!part || part.type !== "proposal")
      throw new Error("That proposal is gone.");
    if (part.status !== "pending") return message;
    const extraParts: AssistantMessagePart[] = [];
    if (input.action === "reject") {
      if (part.source.store === "profile_copilot") {
        for (const groupId of part.source.patchGroupIds) {
          await this.service.rejectProfileCopilotPatchGroup(groupId);
        }
      } else {
        const proposal = await this.repository.getProposal(part.proposalId);
        if (proposal) {
          await this.repository.upsertProposal({
            ...proposal,
            status: "rejected",
            resolvedAt: this.now(),
          });
        }
      }
    } else if (part.source.store === "profile_copilot") {
      for (const groupId of part.source.patchGroupIds) {
        await this.service.applyProfileCopilotPatchGroup(groupId);
      }
    } else {
      const proposal = await this.repository.getProposal(part.proposalId);
      if (!proposal) throw new Error("That proposal is gone.");
      const chosen = proposal.items.filter(
        (item) => !input.itemIds?.length || input.itemIds.includes(item.id),
      );
      const session = this.detachedSession(input.conversationId, message.id);
      if (proposal.kind === "job_finder_action") {
        if (proposal.status !== "pending") return message;
        const [resolvedPorts, { executeRegisteredAssistantAction }] =
          await Promise.all([
            this.resolveHostPorts(),
            import("./tools/registered-action-tools"),
          ]);
        for (const item of chosen) {
          const work = () =>
            executeRegisteredAssistantAction(
              item.payload,
              {
                service: this.service,
                ports: resolvedPorts,
                session,
              },
              true,
            );
          const payload = item.payload as { actionId?: string };
          if (payload.actionId === "reset-workspace") {
            afterConfirmation = work;
          } else {
            const result = await work();
            if (result.status === "refused") throw new Error(result.summary);
          }
        }
      } else if (proposal.kind === "profile_operations") {
        const result = await this.service.applyAssistantProfileOperations({
          operations: chosen.map(
            (item) => item.payload as ProfileCopilotPatchOperation,
          ),
          summary: proposal.summary,
          messageId: message.id,
        });
        const entries = result.changes.flatMap((change) =>
          change.entries.map((entry) => ({
            ...entry,
            path: [change.target, ...entry.path],
          })),
        );
        if (entries.length > 0) {
          const recorded = await session.recordChange({
            target: result.changes[0]!.target,
            targetId: null,
            summary: proposal.summary,
            entries,
          });
          extraParts.push(recorded.part);
        }
      }
      await this.repository.upsertProposal({
        ...proposal,
        status: "applied",
        resolvedAt: this.now(),
      });
    }
    const parts = [...message.parts];
    parts[index] = {
      ...part,
      status: input.action === "accept" ? "applied" : "rejected",
    };
    const updated: AssistantMessage = {
      ...message,
      parts: [...parts, ...extraParts].slice(0, 60),
      updatedAt: this.now(),
    };
    await this.repository.upsertMessage(updated);
    await this.emit(input.conversationId, null, {
      type: "message_updated",
      message: updated,
    });
    this.ports.publishWorkspaceUpdate();
    // Reset and restore replace this conversation; finish its confirmation first.
    if (afterConfirmation) {
      try {
        const result = (await afterConfirmation()) as {
          status?: string;
          summary?: string;
        };
        if (result.status === "refused") throw new Error(result.summary);
      } catch (error) {
        // A failed replacement keeps the original conversation and its retry card.
        if (await this.repository.getMessage(message.id)) {
          const proposal = await this.repository.getProposal(part.proposalId);
          if (proposal)
            await this.repository.upsertProposal({
              ...proposal,
              status: "pending",
              resolvedAt: null,
            });
          await this.repository.upsertMessage(message);
          await this.emit(input.conversationId, null, {
            type: "message_updated",
            message,
          });
        }
        throw error;
      }
    }
    return updated;
  }

  async undoChange(
    conversationId: string,
    receiptId: string,
    context?: AssistantMessage["context"],
  ): Promise<AssistantUndoChangeResult> {
    const session = {
      ...this.detachedSession(conversationId, null),
      context: context ?? null,
    };
    const [resolvedPorts, { undoReceipt }] = await Promise.all([
      this.resolveHostPorts(),
      import("./tools"),
    ]);
    const result = await undoReceipt(
      { service: this.service, session, ports: resolvedPorts },
      receiptId,
    );
    // The model did not see the card press; tell it, so later turns do not
    // explain the change away or build on the undone text.
    await this.repository.appendTranscript(conversationId, "person_undo", [
      {
        role: "user",
        content: `[Job Finder, not the person] The person pressed Undo on the change "${result.receipt.summary}". Result: ${result.message}`,
      },
    ]);
    return { receipt: result.receipt, message: result.message };
  }

  /**
   * A message typed while an archived chat was open starts a new chat; the
   * model is told what that archive still holds, so it does not deny it.
   */
  private async noteArchiveForNewChat(
    conversationId: string,
    archive: AssistantConversation,
  ): Promise<void> {
    const { messages } = await this.repository.listMessages(archive.id, {
      limit: 200,
    });
    const pending = messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "proposal" && part.status === "pending"
          ? [part.summary]
          : [],
      ),
    );
    await this.repository.appendTranscript(conversationId, "archive_note", [
      {
        role: "user",
        content: `[Job Finder, not the person] The person wrote the next message while looking at the archived chat "${archive.title}". ${
          pending.length > 0
            ? `That archive still has ${pending.length} suggestion(s) waiting for their Apply or Dismiss: ${pending
                .slice(0, 8)
                .map((summary) => `"${summary}"`)
                .join(", ")}. They act on them in the archive.`
            : "It has no suggestions waiting."
        }`,
      },
    ]);
  }

  /** Tabs taken back, per conversation, with the message that leased them. */
  private readonly takenBackTabs = new Map<
    string,
    { tabId: string; sourceMessageId: string | null }[]
  >();

  private recordTabTakenBack(
    conversationId: string,
    tabId: string,
    sourceMessageId: string | null,
  ): void {
    const list = this.takenBackTabs.get(conversationId) ?? [];
    list.push({ tabId, sourceMessageId });
    this.takenBackTabs.set(conversationId, list.slice(-20));
  }

  private isTabTakenBack(
    conversationId: string,
    tabId: string | null,
    sourceMessageId: string | undefined,
  ): boolean {
    return (this.takenBackTabs.get(conversationId) ?? []).some(
      (entry) =>
        (tabId === null || entry.tabId === tabId) &&
        entry.sourceMessageId === (sourceMessageId ?? null),
    );
  }

  private async syncChangeCard(receipt: AssistantChangeReceipt): Promise<void> {
    if (!receipt.messageId) return;
    const message = await this.repository.getMessage(receipt.messageId);
    if (!message) return;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (
        (part.type === "change" || part.type === "added_sources") &&
        part.receiptId === receipt.id &&
        part.status !== receipt.status
      ) {
        changed = true;
        return { ...part, status: receipt.status };
      }
      return part;
    });
    if (!changed) return;
    const updated: AssistantMessage = {
      ...message,
      parts,
      updatedAt: this.now(),
    };
    await this.repository.upsertMessage(updated);
    await this.emit(message.conversationId, null, {
      type: "message_updated",
      message: updated,
    });
  }

  /** A session for actions the person takes from a message (Undo, Accept). */
  private detachedSession(
    conversationId: string,
    messageId: string | null,
  ): AssistantTurnSession {
    const controller = new AbortController();
    const fake: LiveTurn = {
      turn: {
        id: "detached",
        conversationId,
        trigger: "message",
        sourceMessageId: null,
        status: "running",
        generation: 0,
        startedAt: this.now(),
        endedAt: null,
        model: null,
        usage: null,
        error: null,
        planId: null,
      },
      controller,
      generation: 0,
      replyMessageId: messageId ?? "detached",
      draftText: "",
      attempt: 0,
      activity: null,
      lastSignalAt: Date.now(),
      stallTimer: null,
      stallShown: false,
      modelCallInFlight: false,
      lease: null,
      sourceMessage: null,
      outputs: { parts: [], endTurn: null, activity: [], touched: [] },
      lastPersistedDraftAt: 0,
      runsStarted: [],
    };
    return this.createTurnSession(fake, {
      name: "detached",
      scripted: true,
      capabilities: {
        contextWindowTokens: 1,
        reservedOutputTokens: 1,
        images: false,
      },
      createModel: () => {
        throw new Error("No model in a detached session.");
      },
      summarize: null,
    });
  }

  // ---------------------------------------------------------------------------
  // Mentions, search
  // ---------------------------------------------------------------------------

  async searchMentions(query: string): Promise<AssistantMentionCandidate[]> {
    const candidates: AssistantMentionCandidate[] = [];
    const jobStages = ["found", "shortlisted", "resume", "applied"] as const;
    const [personal, applications, jobPages, resumePages] = await Promise.all([
      this.ports.readPersonalState(),
      this.ports.readCommand("list_applications", { text: query, limit: 10 }),
      Promise.all(
        jobStages.map((stage) =>
          this.ports.readCommand("list_jobs", {
            stage,
            text: query,
            limit: 10,
          }),
        ),
      ),
      Promise.all(
        (["shortlisted", "resume"] as const).map((stage) =>
          this.ports.readCommand("list_shortlisted", {
            stage,
            text: query,
            limit: 10,
          }),
        ),
      ),
    ]);
    const jobs = jobPages.flatMap((page) => page.rows);
    const resumes = resumePages.flatMap((page) => page.rows);
    const comparable = (name: string) =>
      name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/gu, " ")
        .trim();
    const excluded = new Set(
      personal.searchPreferences.companyBlacklist.map(comparable),
    );
    for (const job of jobs) {
      // Excluded employers stay out of suggestions unless already in play.
      if (job.stage === "found" && excluded.has(comparable(job.company)))
        continue;
      candidates.push({
        kind: "job",
        id: String(job.id),
        label: `${job.title} at ${job.company}`.slice(0, 300),
        detail: job.location,
      });
    }
    for (const row of applications.rows)
      candidates.push({
        kind: "application",
        id: String(row.id),
        label: `Application: ${row.title} at ${row.company}`.slice(0, 300),
        detail: row.status,
      });
    for (const row of resumes)
      candidates.push({
        kind: "resume",
        id: String(row.id),
        label: `Resume for ${row.title} at ${row.company}`.slice(0, 300),
        detail: row.resume?.state ?? "Not written",
      });
    const hit = (text: string) =>
      query
        .toLowerCase()
        .split(/\s+/u)
        .filter(Boolean)
        .every((word) => text.toLowerCase().includes(word));
    try {
      for (const document of await this.ports.listDocuments()) {
        if (!hit(document.originalName)) continue;
        candidates.push({
          kind: "file",
          id: document.id,
          label: document.originalName.slice(0, 300),
          detail: document.kind,
        });
      }
    } catch {
      // Files are optional in mentions.
    }
    return candidates.slice(0, 30);
  }

  private async searchConversation(
    conversationId: string,
    query: string,
    limit: number,
  ): Promise<
    { messageId: string; createdAt: string; role: string; excerpt: string }[]
  > {
    const page = await this.repository.listMessages(conversationId, {
      limit: 400,
    });
    const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
    return page.messages
      .filter(
        (message) => message.origin !== "host" || message.role === "assistant",
      )
      .map((message) => ({ message, text: textOf(message) }))
      .filter(
        ({ text }) =>
          text && words.every((word) => text.toLowerCase().includes(word)),
      )
      .slice(-limit)
      .map(({ message, text }) => ({
        messageId: message.id,
        createdAt: message.createdAt,
        role: message.role,
        excerpt: text.slice(0, 800),
      }));
  }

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
        if (operation.status !== "started" || !operation.run) continue;
        const saved = operation.run;
        let restoredJobIds: string[] = [];
        if (saved.kind === "apply_batch" || saved.kind === "apply_queue") {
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
        // A step waiting on the person now is quiet only if the chat already
        // reported it. Records saved before that was kept assume it was.
        const pendingKey = applicationStatus?.pendingHandoffKey;
        const alreadyReported =
          pendingKey !== undefined &&
          (saved.reportedHandoff === undefined ||
            saved.reportedHandoff?.key === hashArguments(pendingKey));
        this.watches.set(key, {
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
        });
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
  }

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
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async freezeContextLists(
    conversationId: string,
    context: AssistantMessage["context"],
  ): Promise<string[]> {
    if (!context) return [];
    const make = async (
      kind: AssistantResultSet["kind"],
      source: AssistantResultSet["source"],
      label: string,
      itemIds: readonly string[],
      coverage: string | null = null,
    ) => {
      const unique = [...new Set(itemIds)];
      if (unique.length === 0) return null;
      const resultSet: AssistantResultSet = {
        id: this.createId("result_set"),
        conversationId,
        kind,
        label,
        itemIds: unique.slice(0, 3000),
        source,
        coverage,
        pageItems: [],
        pageUrl: null,
        createdAt: this.now(),
      };
      await this.repository.upsertResultSet(resultSet);
      return resultSet.id;
    };
    const pending: Promise<string | null>[] = [];
    const list = context.list;
    if (list) {
      const kind =
        list.listKind === "applications"
          ? "applications"
          : list.listKind === "companies"
            ? "companies"
            : "jobs";
      pending.push(
        make(
          kind,
          "screen_selection",
          "Selected on screen",
          list.selectedIds,
          list.filterSummary,
        ),
        make(
          kind,
          "screen_displayed",
          "Shown on screen",
          list.displayedIds,
          list.filterSummary,
        ),
        make(
          kind,
          "screen_filter",
          "All in the current filter",
          list.filteredIds,
          list.filterSummary,
        ),
      );
    }
    // Freeze the focused record and explicit @mentions so follow-ups after
    // navigation or restart keep exact identity without confusing them with
    // ticked screen_selection rows.
    const focused =
      context.focus &&
      (context.focus.kind === "job" || context.focus.kind === "application")
        ? {
            kind:
              context.focus.kind === "application"
                ? ("applications" as const)
                : ("jobs" as const),
            id: context.focus.id,
          }
        : context.editor?.editor === "resume"
          ? { kind: "jobs" as const, id: context.editor.jobId }
          : null;
    if (
      focused &&
      !(
        list &&
        list.selectedIds.length === 1 &&
        list.selectedIds[0] === focused.id
      )
    ) {
      pending.push(
        make(focused.kind, "tool_query", "Focused on screen", [focused.id]),
      );
    }
    const mentionedJobs = context.mentions
      .filter((entry) => entry.kind === "job")
      .map((entry) => entry.id);
    if (mentionedJobs.length > 0) {
      pending.push(
        make("jobs", "tool_query", "Mentioned in message", mentionedJobs),
      );
    }
    const mentionedApps = context.mentions
      .filter((entry) => entry.kind === "application")
      .map((entry) => entry.id);
    if (mentionedApps.length > 0) {
      pending.push(
        make(
          "applications",
          "tool_query",
          "Mentioned in message",
          mentionedApps,
        ),
      );
    }
    const ids = await Promise.all(pending);
    return ids.filter((id): id is string => id !== null);
  }

  /**
   * The lists this conversation showed, in their fixed order, so "the second
   * one" keeps pointing at the same record after older messages are
   * summarized (plan: Long thread), plus recent reversible change receipts so
   * "undo that" survives navigation, compaction and restart.
   */
  private async describeOrderedLists(
    conversationId: string,
  ): Promise<string | null> {
    const rawSets = (await this.repository.listResultSets(conversationId))
      .filter(
        (entry) =>
          entry.source === "tool_query" ||
          entry.source === "page_collection" ||
          entry.source === "screen_selection",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const seenKeys = new Set<string>();
    const sets: AssistantResultSet[] = [];
    for (const set of rawSets) {
      const key = `${set.kind}|${set.label}|${set.itemIds.join(",")}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      sets.push(set);
      if (sets.length >= 6) break;
    }
    const receipts = (await this.repository.listChangeReceipts(conversationId))
      .filter(
        (receipt) =>
          receipt.status === "applied" || receipt.status === "partially_undone",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 4);
    if (sets.length === 0 && receipts.length === 0) return null;
    const titles = new Map<string, string>();
    await Promise.all(
      sets.flatMap((set) =>
        set.itemIds.slice(0, 12).map(async (id) => {
          if (!/^\d+$/u.test(id)) return;
          const key = `${set.kind}:${id}`;
          try {
            const value =
              set.kind === "applications"
                ? await this.ports.readCommand("get_application", {
                    jobId: Number(id),
                  })
                : await this.ports.readCommand("get_job", { id: Number(id) });
            if (value) {
              const job = "job" in value ? value.job : value;
              titles.set(key, `${job.title} at ${job.company}`);
            }
          } catch {
            /* A removed row keeps its frozen position. */
          }
        }),
      ),
    );
    const lines: string[] = [];
    if (sets.length > 0) {
      lines.push(
        "Lists shown earlier, newest first. Their order is fixed: position n always means the same record.",
      );
      for (const set of sets) {
        lines.push(`${set.label} (result set ${set.id}, ${set.createdAt}):`);
        set.itemIds.slice(0, 12).forEach((id, index) => {
          const title = titles.get(`${set.kind}:${id}`);
          lines.push(`  ${index + 1}. ${title ? `${title} ` : ""}[${id}]`);
        });
        if (set.itemIds.length > 12) {
          lines.push(`  … ${set.itemIds.length - 12} more (read_result).`);
        }
      }
    }
    if (receipts.length > 0) {
      lines.push(
        "Recent reversible changes (undo_change by receiptId, newest first):",
      );
      for (const receipt of receipts) {
        lines.push(
          `- ${receipt.id}: ${receipt.summary} (${receipt.status})`,
        );
      }
    }
    return lines.join("\n").slice(0, 8_000);
  }

  private async recentReversibleReceipts(
    conversationId: string,
  ): Promise<{ id: string; summary: string; status: string }[]> {
    return (await this.repository.listChangeReceipts(conversationId))
      .filter(
        (receipt) =>
          receipt.status === "applied" || receipt.status === "partially_undone",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 4)
      .map((receipt) => ({
        id: receipt.id,
        summary: receipt.summary,
        status: receipt.status,
      }));
  }

  private async resultSetsFor(
    message: AssistantMessage,
  ): Promise<AssistantResultSet[]> {
    const sets: AssistantResultSet[] = [];
    for (const id of message.contextResultSetIds) {
      const resultSet = await this.repository.getResultSet(id);
      if (resultSet) sets.push(resultSet);
    }
    return sets;
  }

  private async touchConversation(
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
  }

  private monotonicNow(previous: string | null): string {
    const now = Date.parse(this.now());
    const floor = previous ? Date.parse(previous) + 1 : 0;
    return new Date(Math.max(now, floor)).toISOString();
  }

  private handleStoreFor(conversationId: string): AssistantHandleStore {
    let store = this.handles.get(conversationId);
    if (!store) {
      store = createHandleStore(conversationId.slice(-8));
      this.handles.set(conversationId, store);
    }
    return store;
  }

  private calibratorFor(conversationId: string): TokenCalibrator {
    let calibrator = this.calibrators.get(conversationId);
    if (!calibrator) {
      calibrator = createTokenCalibrator();
      this.calibrators.set(conversationId, calibrator);
    }
    return calibrator;
  }

  private async emit(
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
  }

  private log(message: string, detail?: unknown): void {
    (
      this.options.log ??
      ((text, extra) => console.warn(`[assistant] ${text}`, extra ?? ""))
    )(message, detail);
  }
}
