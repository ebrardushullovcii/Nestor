import { type AssistantLiveWork } from "../run-progress/work-state";
import { randomUUID } from "node:crypto";
import type { createContextParts } from "@nestor/agent-runtime";
import {
  type AgentLoopMessage,
  type ConversationModel,
  type ConversationTurnEvent,
  type TokenCalibrator,
} from "@nestor/agent-runtime";
import {
  type AssistantNavigationDisplay,
  type AssistantActivity,
  type AssistantChangeReceipt,
  type AssistantConversation,
  type AssistantEvent,
  type AssistantEventPayload,
  type AssistantMessage,
  type AssistantMessagePart,
  type AssistantResolveProposalInput,
  type AssistantResultSet,
  type AssistantRunRef,
  type AssistantSendMessageInput,
  type AssistantSendMessageResult,
  type AssistantTaskPlan,
  type AssistantTurn,
} from "@nestor/contracts";
import { type AssistantRepository } from "@nestor/db";
import { type AssistantWorkspaceCommands } from "../actions/workspace-commands";
import { type AssistantBrowserLease } from "../assistant-browser-port";
import { type AssistantHostPorts } from "../turns/tool-contracts";
import type * as AssistantPrompt from "../prompt";
import type { toConversationTool } from "../turns/tool-kit";
import {
  type AssistantHandleStore,
  type AssistantToolDefinition,
  type AssistantToolOutputs,
  type AssistantTurnSession,
} from "../turns/tool-kit";
import { type AssistantCatalogMode } from "../tools";
import { type LinkedNeedSnapshot } from "../actions/remembered-need-lookup";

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

export interface LiveTurn {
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
  /** The reply is owed to the person, so background updates wait for it. */
  answeringPerson: boolean;
  outputs: AssistantToolOutputs;
  lastPersistedDraftAt: number;
  runsStarted: AssistantRunRef[];
}

export interface RunWatch {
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

export class SessionHostState {
  readonly resolvingProposals = new Map<string, Promise<AssistantMessage>>();

  readonly navigationRequests = new Map<
    string,
    {
      conversationId: string;
      resolve: (display: AssistantNavigationDisplay) => void;
    }
  >();

  readonly repository: AssistantRepository;

  readonly service: AssistantWorkspaceCommands;

  readonly ports: AssistantHostPorts;

  loadedCommandsPromise: Promise<readonly AssistantToolDefinition[]> | null =
    null;

  readonly options: AssistantSessionHostOptions;

  readonly live = new Map<string, LiveTurn>();

  readonly watches = new Map<string, RunWatch>();
  /** The person's message behind each background update still waiting. */
  readonly updateSources = new Map<string, string>();

  watchCheckInFlight: Promise<void> | null = null;

  watchCheckQueued = false;

  readonly handles = new Map<string, AssistantHandleStore>();

  readonly calibrators = new Map<string, TokenCalibrator>();

  readonly contextParts = new Map<
    string,
    ReturnType<typeof createContextParts>
  >();

  readonly profileReadDone = new Set<string>();

  generationCounter = 0;

  watchTimer: ReturnType<typeof setInterval> | null = null;

  watchCheckPending = false;

  /** Update-driven watch checks wait until then; see `checkWatches`. */
  watchCheckRestUntil = 0;

  /** Chat questions tied to a Needs you step, by conversation and question. */
  readonly linkedQuestions = new Map<
    string,
    {
      conversationId: string;
      questionId: string;
      requestId: string;
      /** The Needs you question it stands for, read when it was asked. */
      need: Promise<LinkedNeedSnapshot | null> | undefined;
    }
  >();

  questionSyncPending = false;

  /** Notes for the model's next turn about questions settled elsewhere. */
  readonly answeredElsewhere = new Map<string, string[]>();

  readonly liveWorkCache = new Map<
    string,
    { at: number; value: Promise<AssistantLiveWork> }
  >();

  closed = false;

  readonly now: () => string;

  readonly createId: (prefix: string) => string;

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

  /** Tabs taken back, per conversation, with the message that leased them. */
  readonly takenBackTabs = new Map<
    string,
    { tabId: string; sourceMessageId: string | null }[]
  >();
}

interface SessionHostMethods {
  resolveHostPorts(): Promise<AssistantHostPorts>;
  createConversation(): Promise<AssistantConversation>;
  sendMessage(
    rawInput: AssistantSendMessageInput,
  ): Promise<AssistantSendMessageResult>;
  stop(conversationId: string, reason?: string): Promise<void>;
  stopWatchedRuns(
    conversationId: string,
    startedThisTurn: readonly AssistantRunRef[],
  ): Promise<void>;
  readPersonalState(): ReturnType<AssistantHostPorts["readPersonalState"]>;
  liveWork(
    conversationId: string,
    snapshot: Awaited<ReturnType<AssistantHostPorts["readPersonalState"]>>,
    fresh?: boolean,
  ): Promise<AssistantLiveWork>;
  cancelRun(run: AssistantRunRef): Promise<void>;
  startTurn(
    conversationId: string,
    sourceMessage: AssistantMessage | null,
    trigger: AssistantTurn["trigger"],
    hostNote?: string,
  ): Promise<AssistantTurn | null>;
  executeTurn(live: LiveTurn, hostNote?: string): Promise<void>;
  buildOpeningMessage(
    live: LiveTurn,
    buildContextBlock: typeof AssistantPrompt.buildContextBlock,
    hostNote?: string,
  ): Promise<AgentLoopMessage>;
  takeSteering(
    live: LiveTurn,
    buildContextBlock: typeof AssistantPrompt.buildContextBlock,
  ): Promise<string[]>;
  onTurnEvent(
    live: LiveTurn,
    event: ConversationTurnEvent,
    calibrator: TokenCalibrator,
    lastEstimate: () => number,
  ): Promise<void>;
  setActivity(
    live: LiveTurn,
    activity: AssistantActivity | null,
  ): Promise<void>;
  startStallWatch(live: LiveTurn): void;
  stopStallWatch(live: LiveTurn): void;
  finishTurn(
    live: LiveTurn,
    outcome: {
      status: AssistantTurn["status"];
      error: string | null;
      usage?: AssistantTurn["usage"];
      replyParts: AssistantMessagePart[];
    },
  ): Promise<void>;
  startWaitingMessage(conversationId: string): Promise<void>;
  appendNotice(
    conversationId: string,
    turnId: string | null,
    kind: "compacted" | "continued" | "interrupted",
    text: string,
  ): Promise<void>;
  withOperationRecord(
    tool: ReturnType<typeof toConversationTool>,
    live: LiveTurn,
    effect: "read" | "local_write" | "external",
  ): ReturnType<typeof toConversationTool>;
  contextMaxChars(handle: AssistantModelHandle): number;
  createTurnSession(
    live: LiveTurn,
    handle: AssistantModelHandle,
  ): AssistantTurnSession;
  releaseLease(live: LiveTurn, reason: string): Promise<void>;
  savePlan(plan: AssistantTaskPlan): Promise<void>;
  watch(input: {
    conversationId: string;
    run: AssistantRunRef;
    note: string;
    sourceMessageId: string | null;
    turnId: string;
    resumed?: boolean;
    /** The chat only follows this run; see `AssistantTurnSession.watchRun`. */
    follow?: boolean;
  }): Promise<void>;
  saveWatchRun(watch: RunWatch): Promise<void>;
  ensureWatchTimer(): void;
  activeWatchActivity(conversationId: string): AssistantActivity | null;
  clearIdleActivity(conversationId: string): Promise<void>;
  closeQuestionsAnsweredElsewhere(): Promise<void>;
  checkWatches(): Promise<void>;
  checkWatchesOnce(): Promise<void>;
  continueAfterRun(
    watch: RunWatch,
    summary: string,
    details: unknown,
    options?: { hasPendingHandoff?: boolean },
  ): Promise<void>;
  resolveProposalOnce(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage>;
  noteArchiveForNewChat(
    conversationId: string,
    archive: AssistantConversation,
  ): Promise<void>;
  recordTabTakenBack(
    conversationId: string,
    tabId: string,
    sourceMessageId: string | null,
  ): void;
  isTabTakenBack(
    conversationId: string,
    tabId: string | null,
    sourceMessageId: string | undefined,
  ): boolean;
  syncChangeCard(receipt: AssistantChangeReceipt): Promise<void>;
  detachedSession(
    conversationId: string,
    messageId: string | null,
  ): AssistantTurnSession;
  searchConversation(
    conversationId: string,
    query: string,
    limit: number,
  ): Promise<
    { messageId: string; createdAt: string; role: string; excerpt: string }[]
  >;
  freezeContextLists(
    conversationId: string,
    context: AssistantMessage["context"],
  ): Promise<string[]>;
  describeOrderedLists(conversationId: string): Promise<string | null>;
  recentReversibleReceipts(
    conversationId: string,
  ): Promise<{ id: string; summary: string; status: string }[]>;
  resultSetsFor(message: AssistantMessage): Promise<AssistantResultSet[]>;
  touchConversation(
    conversation: AssistantConversation,
    message: AssistantMessage,
    titleSource: string | null,
  ): Promise<void>;
  monotonicNow(previous: string | null): string;
  handleStoreFor(conversationId: string): AssistantHandleStore;
  calibratorFor(conversationId: string): TokenCalibrator;
  emit(
    conversationId: string,
    turnId: string | null,
    payload: AssistantEventPayload,
    persist?: boolean,
  ): Promise<void>;
  log(message: string, detail?: unknown): void;
}

export type SessionHostContext = SessionHostState & SessionHostMethods;
