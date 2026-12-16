import { traceOurs, traceEvent, withTraceScope } from "@nestor/core/run-trace";
import type { ModelImageInput } from "@nestor/contracts";
import { isAgentRunAborted } from "./cancellation";
import { observeModel, observeTool, type RuntimeObservers } from "./observers";
import { createContextHistory } from "./context-history";
import { createContextParts, isModelInputLimit } from "./context-parts";
import { foldSupersededContent, type SupersededRewrite } from "./context-fold";
/**
 * The one loop every Job Finder agent runs on.
 *
 * The model is told the goal, given tools, and left to decide. This loop does
 * the small set of things that must not depend on a model being right, and
 * nothing else:
 *
 * - it hands each tool's answer back, including a browser failure, as a fact
 *   the model can act on rather than as the end of the run
 * - it honors Stop and detects silent connections; the model decides when
 *   attempts have made no progress and what to try next
 * - it trims a long conversation so a run that takes hundreds of steps keeps
 *   fitting, and says what it trimmed
 * - it shortens old tool answers (mostly page views the model has since moved
 *   past), so each turn sends the current page rather than every page so far
 *
 * Deciding where to go, what to press, when the goal is met, and what to tell
 * the person is the model's. See ADR 0023.
 */

import {
  DEFAULT_MODEL_IDLE_TIMEOUT_MS,
  ModelTurnTimeoutError,
  runModelTurn,
  type ModelTurnConnection,
  type ModelTurnStreamEvent,
} from "./model-turn";

/**
 * Private model state a route needs back on its later tool turns (for
 * example DeepSeek thinking-mode reasoning). Opaque to the loop; providers
 * send it only to the route that produced it.
 */
export interface AgentLoopContinuation {
  /** DeepSeek reasoning text, or Anthropic Messages content blocks as JSON. */
  kind: "reasoning_content" | "message_content";
  route: string;
  text: string;
}

export type AgentLoopMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string;
      toolCalls?: AgentLoopToolCall[];
      continuation?: AgentLoopContinuation;
    }
  | {
      role: "tool";
      toolCallId: string;
      content: string;
      images?: ModelImageInput[];
    };

export interface AgentLoopToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** The shape the model is handed for one tool. */
export interface AgentLoopToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
      allOf?: Record<string, unknown>[];
    };
  };
}

export interface AgentLoopModel {
  chatWithTools: (
    messages: AgentLoopMessage[],
    tools: AgentLoopToolDefinition[],
    options?: {
      signal?: AbortSignal;
      parallelToolCalls?: boolean;
      onStreamEvent?: (event: ModelTurnStreamEvent) => void;
      connection?: ModelTurnConnection;
    },
  ) => Promise<{
    content?: string;
    toolCalls?: AgentLoopToolCall[];
    continuation?: AgentLoopContinuation;
    /**
     * The route reads this conversation from a prompt cache that an edit to
     * an earlier message invalidates, and an edit also discards its preserved
     * thinking. The loop keeps this history append-only between any folds
     * the host explicitly configures.
     */
    appendOnlyHistory?: boolean;
  }>;
}

/** What the model said when it finished, in its own words plus typed extras. */
export interface AgentLoopFinish {
  reason: string;
  /** Optional verified tool output retained in the conversation transcript. */
  output?: string;
  stuck: boolean;
  needsPerson: boolean;
  data: Record<string, unknown>;
}

export type AgentLoopToolOutcome =
  /** The tool did its work, or refused with a reason. Either way the model reads it. */
  | {
      kind: "ok";
      content: string;
      images?: ModelImageInput[];
      progress?: boolean;
      /**
       * How the step went, for hosts that show activity: a refusal or a
       * failed attempt still hands its words back to the model.
       */
      status?: "done" | "failed" | "refused";
      /** Remaining calls were proposed against a page or decision that is no longer current. */
      stopBatch?: boolean;
    }
  /** The model finished. */
  | { kind: "finish"; finish: AgentLoopFinish }
  /** A safety rule ended the run. The person reads `reason`. */
  | { kind: "stop"; reason: string; data?: unknown };

export interface AgentLoopToolContext {
  step: number;
  signal?: AbortSignal;
  /** Liveness from a long-running tool, including nested model streams. */
  onProgress?: () => void;
}

export interface AgentLoopTool {
  definition: AgentLoopToolDefinition;
  /** Identifies a wait tool to hosts. */
  isWait?: boolean;
  /** Page errors use the tool's browser error description. */
  failureKind?: "browser" | "tool";
  /** Converts a page-library exception into safe, plain words for the model. */
  describeError?: (error: unknown) => string;
  /** Receives the raw JSON the model sent; the tool parses and validates it. */
  execute: (
    rawArguments: string,
    context: AgentLoopToolContext,
  ) => Promise<AgentLoopToolOutcome>;
}

/** How one tool call in a model reply went, for diagnostics only. */
export type AgentLoopToolCallStatus =
  | "done"
  | "failed"
  | "refused"
  | "finished"
  | "stopped"
  | "error"
  | "idle"
  | "not_attempted"
  | "unknown_tool";

export type AgentLoopTurnEvent =
  | { type: "tool_call"; toolName: string; status: AgentLoopToolCallStatus }
  /** The reply had no tool call. */
  | { type: "no_tool_reply" }
  /** The model connection went idle and was disconnected before asking again. */
  | { type: "reconnected" };

/** The reminder after a reply that called no tool: nothing ran, so nothing changed. */
export const NO_TOOL_CALL_REMINDER =
  "Your last reply called no tool, so nothing was done and the page is unchanged since the last tool result. Reply with your next tool call, or call finish if there is nothing left to do.";

export interface AgentLoopCeilings {
  /** @deprecated Ignored. Runs have no step ceiling (ADR 0079). */
  maxSteps?: number;
  /** @deprecated Ignored. The model decides whether it is stuck. */
  noProgressStepLimit?: number;
  /** @deprecated Ignored. Browser failures go back to the model. */
  browserFailureLimit?: number;
  /** Silence between stream events for a model without its own connection clock. */
  modelIdleTimeoutMs?: number;
  /** Silence in a tool that reports no progress. */
  toolIdleTimeoutMs?: number;
}

export interface AgentLoopOptions extends RuntimeObservers {
  /** System prompt, opening messages, and anything a resumed run already had. */
  messages: AgentLoopMessage[];
  /** Run-owned snapshots supplied by the host and disposed with the loop. */
  contextParts?: ReturnType<typeof createContextParts>;
  model: AgentLoopModel;
  tools: AgentLoopTool[];
  /** What the run is on, in the person's words: "the careers site". */
  subjectLabel: string;
  ceilings?: AgentLoopCeilings;
  /** Called after every step with the loop's own one-line note. */
  onStep?: (info: {
    step: number;
    note: string;
    progressSteps: number;
    elapsedMs: number;
  }) => void | Promise<void>;
  /** @deprecated Ignored. The model decides when it is stuck. */
  describeStall?: () => string | null;
  /** Rough size at which older turns are trimmed. */
  compactionMaxChars?: number;
  /** Keep exact compacted messages accessible through read_context_history. */
  retainCompactedHistory?: boolean;
  /**
   * Tool answers older than the most recent few are cut to this many
   * characters. A page view is out of date once the model has acted again;
   * it can always look at the page anew. Null keeps every answer whole.
   */
  staleToolResultChars?: number | null;
  /**
   * How many of the newest tool answers stay whole. Defaults to four; a host
   * whose answers are long page views can keep fewer.
   */
  staleToolResultKeepRecent?: number;
  /** Old long answers to collect before shortening them. Defaults to four. */
  staleToolResultBatchSize?: number;
  parallelToolCalls?: boolean;
  /** Host supplies a fresh observation after a response batch, if needed. */
  afterToolBatch?: () => Promise<string | null>;
  /**
   * After a tool stops reporting progress, the host reads its subject again
   * so the model decides from what is there now, not from a bare give-up.
   * The read runs under the same idle detection. When the read goes silent
   * too, the subject no longer responds: the run ends as stalled with the
   * host's sentence instead of handing the model step after silent step.
   */
  afterToolIdle?: {
    read: (toolName: string) => Promise<string>;
    unresponsive: (toolName: string, idleMs: number) => string;
  };
  /** Finish from the host's verified state before spending another model call. */
  beforeModelTurn?: () =>
    AgentLoopFinish | null | Promise<AgentLoopFinish | null>;
  /**
   * A reply with words and no tool call. The host may take it as a step of
   * its own (most often the model reporting that it is done) instead of the
   * loop spending a turn asking for a tool. Null keeps the default reminder.
   */
  onReplyWithoutTool?: (
    content: string,
  ) => Promise<AgentLoopToolOutcome | null>;
  onHistoryCompacted?: (messages: readonly AgentLoopMessage[]) => string | null;
  /**
   * Earlier messages the host has superseded, such as a page view the model
   * has acted past, each as its one-line receipt. The loop folds them in one
   * batch once that frees more than it makes the provider read again (see
   * context-fold), and keeps every folded message readable word for word
   * with read_context_history.
   */
  supersededContent?: (
    messages: readonly AgentLoopMessage[],
  ) => readonly SupersededRewrite[];
  /** Fold superseded wire content at this threshold, including cached history. */
  supersededContentBatchChars?: number;
  /**
   * Batch threshold used only on append-only (prompt-cached) routes so
   * superseded views fold at deterministic cache-preserving checkpoints
   * without changing eager folding on non-cached routes.
   */
  supersededContentAppendOnlyBatchChars?: number;
  /** Earlier messages the host can fold to exact archives after connection idle. */
  supersededContentOnReconnect?: AgentLoopOptions["supersededContent"];
  /** Called for every attempted tool, including failures. */
  onToolTiming?: (step: { toolName: string; durationMs: number }) => void;
  /** Value-free per-request diagnostics: how each call went, words without a call, reconnects. */
  onTurnEvent?: (event: AgentLoopTurnEvent) => void;
  signal?: AbortSignal;
  now?: () => Date;
}

export type AgentLoopEnding =
  | "finished"
  | "stopped"
  | "stalled"
  | "timed_out"
  | "ceiling"
  | "aborted"
  | "browser_failed"
  | "model_failed";

export interface AgentLoopResult {
  ending: AgentLoopEnding;
  /** One plain sentence about how the run ended. Shown to the person as-is. */
  reason: string;
  finish: AgentLoopFinish | null;
  stop: { reason: string; data?: unknown } | null;
  steps: number;
  progressSteps: number;
  /** One line per turn: what the model asked for and what came of it. */
  turnNotes: string[];
  messages: AgentLoopMessage[];
  timing: {
    totalMs: number;
    modelMs: number;
    toolMs: number;
    modelTurns: number;
  };
}

const DEFAULT_COMPACTION_MAX_CHARS = 360_000;
const COMPACTION_KEEP_RECENT = 14;
const DEFAULT_STALE_TOOL_RESULT_CHARS = 700;
/** Tool answers kept whole, counted from the newest. */
const STALE_TOOL_RESULT_KEEP_RECENT = 4;
/**
 * Old answers are shortened a few at a time, so the conversation's start
 * stays the same for several turns and the provider's prompt cache holds.
 */
const STALE_TOOL_RESULT_BATCH = 4;
const STALE_TOOL_RESULT_NOTE =
  "[Older answer shortened to save room. Look again for the page as it is now.]";

export function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function endSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

function messageChars(message: AgentLoopMessage): number {
  const base =
    message.content.length +
    (message.role === "assistant"
      ? (message.continuation?.text.length ?? 0)
      : 0);
  return message.role === "assistant" && message.toolCalls
    ? base + JSON.stringify(message.toolCalls).length
    : base;
}

/**
 * Trims the middle of a long conversation.
 *
 * The opening (system prompt and the goal) and the most recent turns stay
 * word for word. Everything between is replaced by the loop's own turn notes,
 * so the model still knows what it did and what came of it.
 */
function compactMessages(
  messages: AgentLoopMessage[],
  openingCount: number,
  turnNotes: readonly string[],
  maxChars: number,
): AgentLoopMessage[] {
  const total = messages.reduce(
    (sum, message) => sum + messageChars(message),
    0,
  );
  if (
    total <= maxChars ||
    messages.length <= openingCount + COMPACTION_KEEP_RECENT
  ) {
    return messages;
  }
  // Cut only at an assistant message, so a tool result never loses the call
  // it answers.
  let cut = messages.length - COMPACTION_KEEP_RECENT;
  while (cut > openingCount && messages[cut]?.role !== "assistant") {
    cut -= 1;
  }
  if (cut <= openingCount) {
    return messages;
  }
  const summary = [
    "Earlier turns were trimmed to save room. What happened in them, in order:",
    ...turnNotes.map((note) => `- ${note}`),
    "The most recent turns follow in full.",
  ].join("\n");
  return [
    ...messages.slice(0, openingCount),
    { role: "user", content: summary },
    ...messages.slice(cut),
  ];
}

/**
 * Cuts tool answers older than the most recent few down to their opening
 * lines, which say what the step did and where it landed. Answers already
 * short enough, and the opening messages, stay as they are.
 */
function shortenStaleToolResults(
  messages: AgentLoopMessage[],
  openingCount: number,
  maxChars: number,
  keepRecent: number,
  batchSize: number,
): AgentLoopMessage[] {
  const stale: number[] = [];
  let seen = 0;
  for (let index = messages.length - 1; index >= openingCount; index -= 1) {
    const message = messages[index];
    if (message?.role !== "tool") continue;
    seen += 1;
    if (
      seen > keepRecent &&
      message.content.length > maxChars + STALE_TOOL_RESULT_NOTE.length + 2
    ) {
      stale.push(index);
    }
  }
  if (stale.length < batchSize) {
    return messages;
  }
  const next = [...messages];
  for (const index of stale) {
    const message = next[index];
    if (message?.role !== "tool") continue;
    const head = message.content.slice(0, maxChars);
    const lineEnd = head.lastIndexOf("\n");
    const cut = lineEnd > maxChars / 2 ? head.slice(0, lineEnd) : head;
    next[index] = {
      ...message,
      content: `${cut.trimEnd()}\n${STALE_TOOL_RESULT_NOTE}`,
    };
  }
  return next;
}

export async function runAgentLoop(
  options: AgentLoopOptions,
): Promise<AgentLoopResult> {
  const contextParts = options.contextParts ?? createContextParts();
  try {
    return await runAgentLoopWithContextParts(options, contextParts);
  } finally {
    contextParts.dispose();
  }
}

async function runAgentLoopWithContextParts(
  options: AgentLoopOptions,
  contextParts: ReturnType<typeof createContextParts>,
): Promise<AgentLoopResult> {
  const now = options.now ?? (() => new Date());
  const startedAtMs = now().getTime();
  const compactionMaxChars =
    options.compactionMaxChars ?? DEFAULT_COMPACTION_MAX_CHARS;
  const staleToolResultChars =
    options.staleToolResultChars === undefined
      ? DEFAULT_STALE_TOOL_RESULT_CHARS
      : options.staleToolResultChars;
  const staleToolResultKeepRecent = Math.max(
    1,
    Math.floor(
      options.staleToolResultKeepRecent ?? STALE_TOOL_RESULT_KEEP_RECENT,
    ),
  );
  const staleToolResultBatchSize = Math.max(
    1,
    Math.floor(options.staleToolResultBatchSize ?? STALE_TOOL_RESULT_BATCH),
  );

  let messages: AgentLoopMessage[] = [...options.messages];
  const openingCount = messages.length;
  const contextHistory =
    options.retainCompactedHistory ||
    options.supersededContent ||
    options.supersededContentOnReconnect
      ? createContextHistory(compactionMaxChars)
      : null;
  const tools = [
    ...options.tools,
    ...(contextHistory ? [contextHistory.tool] : []),
    contextParts.tool,
  ];
  const toolsByName = new Map(
    tools.map((tool) => [tool.definition.function.name, tool]),
  );
  const definitions = tools.map((tool) => tool.definition);
  const definitionsChars = JSON.stringify(definitions).length;
  const turnNotes: string[] = [];

  let steps = 0;
  // Messages the last model request sent; a fold that rewrites inside them
  // makes the provider read them again.
  let sentMessages = 0;
  // Set once the route asks for an unedited history (see AgentLoopModel).
  let appendOnlyHistory = false;
  let progressSteps = 0;
  let modelMs = 0;
  let toolMs = 0;
  let modelTurns = 0;

  const elapsed = (): number => now().getTime() - startedAtMs;
  const note = async (text: string): Promise<void> => {
    turnNotes.push(`turn ${steps}: ${text}`);
    await options.onStep?.({
      step: steps,
      note: text,
      progressSteps,
      elapsedMs: elapsed(),
    });
  };
  const result = (
    ending: AgentLoopEnding,
    reason: string,
    extra: {
      finish?: AgentLoopFinish;
      stop?: { reason: string; data?: unknown };
    } = {},
  ): AgentLoopResult => {
    if (["timed_out", "ceiling", "stalled"].includes(ending))
      traceOurs(
        "packages/agent-runtime/src/agent-loop.ts:runAgentLoop",
        ending === "timed_out" ? "timed_out" : "capped",
        reason,
      );
    return {
      ending,
      reason,
      finish: extra.finish ?? null,
      stop: extra.stop ?? null,
      steps,
      progressSteps,
      turnNotes,
      // The live model history is private. Hosts receive only the public transcript.
      messages: messages.map((message) =>
        message.role === "assistant"
          ? {
              role: message.role,
              content: message.content,
              ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
            }
          : message,
      ),
      timing: { totalMs: elapsed(), modelMs, toolMs, modelTurns },
    };
  };
  const markProgress = (): void => {
    progressSteps += 1;
  };

  while (true) {
    if (options.signal?.aborted) {
      return result(
        "aborted",
        `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
      );
    }

    const hostedFinish = await options.beforeModelTurn?.();
    if (hostedFinish)
      return result("finished", endSentence(hostedFinish.reason), {
        finish: hostedFinish,
      });
    steps += 1;
    await note("asking the assistant what to do next");
    let response: Awaited<ReturnType<AgentLoopModel["chatWithTools"]>>;
    let providerWaiting = false;
    while (true) {
      const modelStartedAt = now().getTime();
      const requestChars = Math.max(1, compactionMaxChars - definitionsChars);
      const modelMessages = contextParts.prepare(messages, requestChars);
      sentMessages = messages.length;
      try {
        response = await runModelTurn(
          (turnOptions) =>
            observeModel(
              options,
              {
                messages: modelMessages,
                tools: definitions,
                parallelToolCalls: options.parallelToolCalls,
              },
              () =>
                options.model.chatWithTools(modelMessages, definitions, {
                  ...turnOptions,
                  ...(options.parallelToolCalls === undefined
                    ? {}
                    : { parallelToolCalls: options.parallelToolCalls }),
                }),
            ),
          {
            signal: options.signal,
            idleTimeoutMs: options.ceilings?.modelIdleTimeoutMs,
            recoverOnTransportIdle: Boolean(
              options.supersededContentOnReconnect,
            ),
            onStreamEvent: (event) => {
              if (event.type === "provider_wait") {
                if (!providerWaiting) void note("waiting for the AI provider");
                providerWaiting = true;
              } else if (event.type === "attempt_started" && providerWaiting) {
                providerWaiting = false;
                void note("asking the assistant what to do next");
              }
            },
          },
        );
        break;
      } catch (error) {
        if (options.signal?.aborted) {
          return result(
            "aborted",
            `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
          );
        }
        if (isModelInputLimit(error)) {
          contextParts.recover(
            Math.min(requestChars, JSON.stringify(modelMessages).length),
          );
          const recovered = contextParts.prepare(messages, requestChars);
          if (JSON.stringify(recovered) !== JSON.stringify(modelMessages)) {
            await note(
              "the provider input window was exceeded; resending exact content in readable parts; no actions repeated",
            );
            continue;
          }
        }
        if (error instanceof ModelTurnTimeoutError && error.kind === "idle") {
          const folded =
            contextHistory && options.supersededContentOnReconnect
              ? foldSupersededContent(
                  messages,
                  options.supersededContentOnReconnect(messages),
                  (archived) => contextHistory.archive(archived),
                  0, // The connection is already being rebuilt.
                )
              : null;
          if (folded) messages = folded;
          traceEvent("model_turn_reconnect", {
            abortOrigin: error.origin,
            idleReason: error.idleReason,
            foldedHistory: folded !== null,
          });
          options.onTurnEvent?.({ type: "reconnected" });
          messages.push({
            role: "user",
            content:
              "The last model connection went idle and was disconnected. No reply or actions were received. Continue from the recorded action history.",
          });
          await note(
            "waiting for the AI provider; reconnecting the silent connection",
          );
          continue;
        }
        throw error;
      } finally {
        modelMs += now().getTime() - modelStartedAt;
        modelTurns += 1;
      }
    }

    if (response.appendOnlyHistory) appendOnlyHistory = true;
    const toolCalls = response.toolCalls ?? [];
    if (toolCalls.length === 0) {
      options.onTurnEvent?.({ type: "no_tool_reply" });
      messages.push({
        role: "assistant",
        content: response.content ?? "",
        ...(response.continuation
          ? { continuation: response.continuation }
          : {}),
      });
      const hosted = (response.content ?? "").trim()
        ? await options.onReplyWithoutTool?.(response.content ?? "")
        : null;
      if (hosted?.kind === "finish") {
        await note(
          `finished in words${hosted.finish.stuck ? " as stuck" : ""}${hosted.finish.needsPerson ? " (needs the person)" : ""}: ${hosted.finish.reason}`,
        );
        return result("finished", endSentence(hosted.finish.reason), {
          finish: hosted.finish,
        });
      }
      if (hosted?.kind === "stop") {
        await note(`stopped: ${hosted.reason}`);
        return result("stopped", endSentence(hosted.reason), {
          stop: {
            reason: hosted.reason,
            ...(hosted.data !== undefined ? { data: hosted.data } : {}),
          },
        });
      }
      if (hosted?.kind === "ok") {
        if (hosted.progress) markProgress();
        messages.push({ role: "user", content: hosted.content });
        await note("answered without a tool; the host replied");
        continue;
      }
      messages.push({ role: "user", content: NO_TOOL_CALL_REMINDER });
      await note("answered without a tool");
      continue;
    }

    messages.push({
      role: "assistant",
      content: response.content ?? "",
      toolCalls,
      ...(response.continuation ? { continuation: response.continuation } : {}),
    });

    let ended: AgentLoopResult | null = null;
    let batchStopped = false;
    for (const toolCall of toolCalls) {
      const observedToolStart = Date.now();
      let callStatus: AgentLoopToolCallStatus = "not_attempted";
      try {
        if (ended || batchStopped) {
          messages.push({
            role: "tool",
            toolCallId: toolCall.id,
            content: ended
              ? "The run ended before this step was reached."
              : "This batch stopped before this call. Decide again from the fresh page observation.",
          });
          continue;
        }
        if (options.signal?.aborted) {
          ended = result(
            "aborted",
            `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
          );
          messages.push({
            role: "tool",
            toolCallId: toolCall.id,
            content: "The run was stopped before this step was reached.",
          });
          continue;
        }
        const tool = toolsByName.get(toolCall.function.name);
        if (!tool) {
          callStatus = "unknown_tool";
          batchStopped = options.afterToolBatch !== undefined;
          messages.push({
            role: "tool",
            toolCallId: toolCall.id,
            content: `There is no tool called ${toolCall.function.name}.`,
          });
          await note(`asked for unknown tool ${toolCall.function.name}`);
          continue;
        }

        const toolStartedAt = now().getTime();
        traceEvent("tool_call_started", {
          id: toolCall.id,
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        });
        let outcome: AgentLoopToolOutcome;
        try {
          try {
            outcome = await runModelTurn(
              (turnOptions) =>
                withTraceScope({ toolCallId: toolCall.id }, () =>
                  tool.execute(toolCall.function.arguments, {
                    step: steps,
                    signal: turnOptions.signal,
                    onProgress: () =>
                      turnOptions.onStreamEvent({
                        type: "tool_call_delta",
                        index: 0,
                      }),
                  }),
                ),
              {
                signal: options.signal,
                idleTimeoutMs: options.ceilings?.toolIdleTimeoutMs,
              },
            );
          } catch (error) {
            if (error instanceof ModelTurnTimeoutError)
              throw new ToolIdleError();
            throw error;
          }
        } catch (error) {
          callStatus = error instanceof ToolIdleError ? "idle" : "error";
          batchStopped = options.afterToolBatch !== undefined;
          if (isAgentRunAborted(options.signal)) {
            ended = result(
              "aborted",
              `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
            );
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content: "The run was stopped during this step.",
            });
            continue;
          }
          if (error instanceof ToolIdleError) {
            const idleMs =
              options.ceilings?.toolIdleTimeoutMs ??
              DEFAULT_MODEL_IDLE_TIMEOUT_MS;
            const failure =
              "That step stopped reporting progress and was given up.";
            withTraceScope({ toolCallId: toolCall.id }, () =>
              traceOurs(
                "packages/agent-runtime/src/agent-loop.ts:runAgentLoop/tool",
                "timed_out",
                `${toolCall.function.name} stopped reporting progress (idle=${idleMs})`,
              ),
            );
            await note(`${toolCall.function.name} → took too long`);
            if (!options.afterToolIdle) {
              messages.push({
                role: "tool",
                toolCallId: toolCall.id,
                content: `${failure} Look at the page again before deciding what to do next; if this keeps happening, finish and say what happened.`,
              });
              continue;
            }
            const read = await readAfterToolIdle(
              options.afterToolIdle,
              toolCall.function.name,
              options.ceilings?.toolIdleTimeoutMs,
              options.signal,
            );
            if (read.kind === "aborted") {
              ended = result(
                "aborted",
                `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
              );
              messages.push({
                role: "tool",
                toolCallId: toolCall.id,
                content: "The run was stopped during this step.",
              });
              continue;
            }
            if (read.kind === "unresponsive") {
              const reason = options.afterToolIdle.unresponsive(
                toolCall.function.name,
                idleMs,
              );
              withTraceScope({ toolCallId: toolCall.id }, () =>
                traceOurs(
                  "packages/agent-runtime/src/agent-loop.ts:runAgentLoop/afterToolIdle",
                  "timed_out",
                  `${toolCall.function.name} and the read after it stopped reporting progress (idle=${idleMs})`,
                ),
              );
              await note(`stalled: ${reason}`);
              messages.push({
                role: "tool",
                toolCallId: toolCall.id,
                content: `${failure} ${endSentence(reason)}`,
              });
              ended = result("stalled", endSentence(reason));
              continue;
            }
            // The given-up call cannot be cancelled from here, so the model
            // learns it may still be running alongside the fresh read. Calls
            // it planned after this one were planned against the old page.
            batchStopped = true;
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content:
                read.kind === "read"
                  ? `${failure} It may still be running in the background. Read again after it was given up:\n\n${read.content}`
                  : `${failure} Reading again afterwards also failed: ${endSentence(tool.describeError?.(read.error) ?? "The read failed.")} If this keeps happening, finish and say what happened.`,
            });
            continue;
          }
          if (tool.failureKind !== "browser") {
            const cause =
              error instanceof Error && error.name === "AbortError"
                ? endSentence(error.message)
                : tool.describeError
                  ? endSentence(tool.describeError(error))
                  : null;
            await note(
              `${toolCall.function.name} → tool failure${cause ? `: ${cause}` : ""}`,
            );
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content: `That tool could not complete this step.${cause ? ` ${cause}` : ""} Try a different approach, or finish and explain what remains.`,
            });
            continue;
          }
          const failure = endSentence(
            error instanceof Error && error.name === "AbortError"
              ? error.message
              : (tool.describeError?.(error) ?? "The browser did not respond."),
          );
          await note(`${toolCall.function.name} → browser failure: ${failure}`);
          messages.push({
            role: "tool",
            toolCallId: toolCall.id,
            content: `That step did not complete: ${failure} Look at the page again before deciding what to do next; if this keeps happening, finish and say what happened.`,
          });
          continue;
        } finally {
          const durationMs = Math.max(0, now().getTime() - toolStartedAt);
          toolMs += durationMs;
          options.onToolTiming?.({
            toolName: toolCall.function.name,
            durationMs,
          });
        }

        if (
          outcome.kind === "stop" ||
          (outcome.kind === "ok" && outcome.status === "refused")
        )
          traceOurs(
            "packages/agent-runtime/src/agent-loop.ts:runAgentLoop/tool",
            "blocked",
            outcome.kind === "stop" ? outcome.reason : outcome.content,
          );
        callStatus =
          outcome.kind === "ok"
            ? (outcome.status ?? "done")
            : outcome.kind === "finish"
              ? "finished"
              : "stopped";
        switch (outcome.kind) {
          case "ok": {
            batchStopped =
              outcome.stopBatch === true ||
              outcome.status === "refused" ||
              outcome.status === "failed";
            if (outcome.progress) {
              markProgress();
            }
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content: outcome.content,
              ...(outcome.images ? { images: outcome.images } : {}),
            });
            await note(
              `${toolCall.function.name} → ${outcome.content.split("\n")[0]?.slice(0, 160) ?? "ok"}`,
            );
            break;
          }
          case "finish": {
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content: "Finished.",
            });
            await note(
              `finished${outcome.finish.stuck ? " as stuck" : ""}${outcome.finish.needsPerson ? " (needs the person)" : ""}: ${outcome.finish.reason}`,
            );
            ended = result("finished", endSentence(outcome.finish.reason), {
              finish: outcome.finish,
            });
            break;
          }
          case "stop": {
            messages.push({
              role: "tool",
              toolCallId: toolCall.id,
              content: `Job Finder stopped the run: ${outcome.reason}`,
            });
            await note(`stopped: ${outcome.reason}`);
            ended = result("stopped", endSentence(outcome.reason), {
              stop: {
                reason: outcome.reason,
                ...(outcome.data !== undefined ? { data: outcome.data } : {}),
              },
            });
            break;
          }
          default: {
            const exhaustive: never = outcome;
            throw new Error(
              `Unhandled tool outcome: ${JSON.stringify(exhaustive)}`,
            );
          }
        }
      } finally {
        options.onTurnEvent?.({
          type: "tool_call",
          toolName: toolCall.function.name,
          status: callStatus,
        });
        let message: AgentLoopMessage | undefined;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const candidate = messages[i];
          if (
            candidate?.role === "tool" &&
            candidate.toolCallId === toolCall.id
          ) {
            message = candidate;
            break;
          }
        }
        observeTool(
          options,
          toolCall,
          message?.content ?? null,
          observedToolStart,
        );
      }
    }
    if (ended) {
      return ended;
    }
    let observation: string | null = null;
    if (options.afterToolBatch) {
      const start = now().getTime();
      try {
        observation = await withToolLiveness(
          options.afterToolBatch(),
          options.ceilings?.toolIdleTimeoutMs,
          options.signal,
        );
      } catch (error) {
        if (options.signal?.aborted)
          return result(
            "aborted",
            `Job Finder stopped work on ${options.subjectLabel} before it was finished.`,
          );
        if (error instanceof ToolIdleError)
          traceOurs(
            "packages/agent-runtime/src/agent-loop.ts:runAgentLoop/afterToolBatch",
            "timed_out",
            `observe_after_batch stopped reporting progress (idle=${options.ceilings?.toolIdleTimeoutMs ?? DEFAULT_MODEL_IDLE_TIMEOUT_MS})`,
          );
        observation =
          "The page could not be read after the batch. Observe again before any write.";
      } finally {
        const durationMs = Math.max(0, now().getTime() - start);
        toolMs += durationMs;
        options.onToolTiming?.({ toolName: "observe_after_batch", durationMs });
      }
    }
    if (observation) messages.push({ role: "user", content: observation });
    const batchChars =
      options.supersededContentBatchChars ??
      (appendOnlyHistory
        ? options.supersededContentAppendOnlyBatchChars
        : undefined);
    if (
      options.supersededContent &&
      contextHistory &&
      (batchChars !== undefined || !appendOnlyHistory)
    ) {
      const folded = foldSupersededContent(
        messages,
        options.supersededContent(messages),
        (archived) =>
          batchChars === undefined
            ? contextHistory.archive(archived)
            : contextParts.storeMessage(archived[0]!),
        sentMessages,
        batchChars,
      );
      if (folded) {
        messages = folded;
        traceOurs(
          "packages/agent-runtime/src/agent-loop.ts:foldSupersededContent",
          "rewritten",
          "Superseded page views folded to receipts with exact archives",
        );
      }
    }
    if (staleToolResultChars !== null) {
      const unshortened = messages;
      messages = shortenStaleToolResults(
        messages,
        openingCount,
        staleToolResultChars,
        staleToolResultKeepRecent,
        staleToolResultBatchSize,
      );
      if (messages !== unshortened)
        traceOurs(
          "packages/agent-runtime/src/agent-loop.ts:shortenStaleToolResults",
          "rewritten",
          "Older tool messages shortened before the next model request",
        );
    }
    const beforeCompaction = messages;
    messages = contextHistory
      ? contextHistory.compact(messages, openingCount, turnNotes)
      : compactMessages(messages, openingCount, turnNotes, compactionMaxChars);
    if (messages !== beforeCompaction) {
      traceOurs(
        "packages/agent-runtime/src/agent-loop.ts:compactMessages",
        "rewritten",
        contextHistory
          ? "Older turns moved to exact readable context-history archives at the model window"
          : "Older conversation turns replaced by turn notes",
      );
      const context = options.onHistoryCompacted?.(messages);
      if (context) messages.push({ role: "user", content: context });
    }
  }
}

class ToolIdleError extends Error {
  constructor() {
    super("Tool stopped reporting progress.");
    this.name = "ToolIdleError";
  }
}

/** The host's read after a given-up tool, under the same idle detection. */
async function readAfterToolIdle(
  afterToolIdle: NonNullable<AgentLoopOptions["afterToolIdle"]>,
  toolName: string,
  idleTimeoutMs: number | undefined,
  signal: AbortSignal | undefined,
): Promise<
  | { kind: "read"; content: string }
  | { kind: "failed"; error: unknown }
  | { kind: "unresponsive" }
  | { kind: "aborted" }
> {
  try {
    const content = await withToolLiveness(
      Promise.resolve().then(() => afterToolIdle.read(toolName)),
      idleTimeoutMs,
      signal,
    );
    return { kind: "read", content };
  } catch (error) {
    if (isAgentRunAborted(signal)) return { kind: "aborted" };
    if (error instanceof ToolIdleError) return { kind: "unresponsive" };
    return { kind: "failed", error };
  }
}

/**
 * Resolves with the tool's outcome, or rejects when progress stops or
 * the run is stopped, whichever comes first. The tool's own promise is left
 * to settle on its own; nothing here can cancel a hung page call.
 */
function withToolLiveness<T>(
  work: Promise<T>,
  idleTimeoutMs: number | undefined,
  signal: AbortSignal | undefined,
): Promise<T> {
  return runModelTurn(() => work, { signal, idleTimeoutMs }).catch(
    (error: unknown) => {
      if (error instanceof ModelTurnTimeoutError) throw new ToolIdleError();
      throw error;
    },
  );
}
