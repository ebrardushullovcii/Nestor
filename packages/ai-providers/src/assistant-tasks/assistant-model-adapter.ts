import {
  AgentTaskNonRetryableProviderError,
  type AgentTaskModel,
} from "@nestor/agent-runtime";
import type { AgentTaskValidationIssue, ToolCall } from "@nestor/contracts";
import type { z } from "zod";
import type { AgentCapableJobFinderAiClient } from "../shared";
import type { ModelReasoningTask } from "../transport/model-route-options";

export function jsonObject(
  properties: Record<string, unknown>,
  required: string[] = [],
) {
  return {
    type: "object",
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

export function jsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

export function canonicalizeStableJson(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      return value.map((entry) => canonicalizeStableJson(entry, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalizeStableJson(entry, seen)]);
      return Object.fromEntries(entries);
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

const OPENING_PREFIX_MAX_WAIT_MS = 10_000;

type PrefixWarmWave = { ready: Promise<void>; active: number };

const openingPrefixWaves = new WeakMap<object, Map<string, PrefixWarmWave>>();

/**
 * Gives the provider one completed opening turn to populate its prompt cache
 * before parallel sibling tasks with the same shared prefix fan out. Applied
 * only on turn 1 (opening `[system, user]`), emits `provider_wait` while
 * queued so `runModelTurn` never triggers a false idle timeout, and bounds the
 * wait so a retrying or slow lead never stalls followers indefinitely.
 */
async function withWarmOpeningPrefix<T>(
  client: object,
  key: string,
  options: {
    signal?: AbortSignal | undefined;
    onStreamEvent?: Parameters<AgentTaskModel["chat"]>[0]["onStreamEvent"];
    maxWaitMs?: number | undefined;
  },
  send: () => Promise<T>,
): Promise<T> {
  const { signal, onStreamEvent } = options;
  signal?.throwIfAborted();
  let waves = openingPrefixWaves.get(client);
  if (!waves) {
    waves = new Map();
    openingPrefixWaves.set(client, waves);
  }
  const first = waves.get(key);
  let release: (() => void) | undefined;
  const wave = first ?? {
    ready: new Promise<void>((resolve) => {
      release = resolve;
    }),
    active: 0,
  };
  if (!first) waves.set(key, wave);
  wave.active += 1;
  try {
    if (first) {
      const waitMs = options.maxWaitMs ?? OPENING_PREFIX_MAX_WAIT_MS;
      onStreamEvent?.({ type: "provider_wait", delayMs: waitMs });
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        const racers: Array<Promise<void>> = [
          wave.ready,
          new Promise<void>((resolve) => {
            waitTimer = setTimeout(resolve, waitMs);
            waitTimer.unref?.();
          }),
        ];
        if (signal) {
          racers.push(
            new Promise<never>((_resolve, reject) => {
              onAbort = () =>
                reject(
                  signal.reason instanceof Error
                    ? signal.reason
                    : new DOMException("Aborted", "AbortError"),
                );
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          );
        }
        await Promise.race(racers);
      } finally {
        if (waitTimer) clearTimeout(waitTimer);
        if (onAbort && signal) signal.removeEventListener("abort", onAbort);
      }
      signal?.throwIfAborted();
      onStreamEvent?.({ type: "attempt_started", attempt: 0 });
      return await send();
    }
    return await send();
  } finally {
    release?.();
    if (--wave.active === 0) waves.delete(key);
  }
}

export function clientContextWindowTokens(
  client: AgentCapableJobFinderAiClient,
): number | null {
  const tokens = client.getStatus().modelContextWindowTokens;
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0
    ? tokens
    : null;
}

export function createModelAdapter(
  client: AgentCapableJobFinderAiClient,
  conversationKey?: string,
  options?: {
    contentToToolCalls?: (content: string) => ToolCall[] | null;
    preventRuntimeRetries?: boolean;
    reasoningTask?: ModelReasoningTask;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
    warmOpeningPrefix?: boolean;
  },
): AgentTaskModel {
  const status = client.getStatus();
  return {
    model: status.model,
    reasoningEffort: null,
    async chat(input) {
      try {
        const send = () =>
          client.chatWithTools(
            input.messages.map((message) => {
              if (message.role === "tool") {
                return {
                  role: "tool" as const,
                  toolCallId: message.toolCallId ?? "missing_tool_call_id",
                  content: message.content,
                };
              }
              if (message.role === "assistant") {
                return {
                  role: "assistant" as const,
                  content: message.content,
                  ...(message.toolCalls
                    ? { toolCalls: message.toolCalls }
                    : {}),
                  ...(message.continuation
                    ? { continuation: message.continuation }
                    : {}),
                };
              }
              return { role: message.role, content: message.content };
            }),
            [...input.tools],
            {
              ...(input.signal ? { signal: input.signal } : {}),
              ...(input.onStreamEvent
                ? { onStreamEvent: input.onStreamEvent }
                : {}),
              ...(conversationKey ? { conversationKey } : {}),
              ...(options?.stableSystem
                ? { stableSystem: options.stableSystem }
                : {}),
              ...(options?.stableLead
                ? { stableLead: options.stableLead }
                : {}),
              ...(options?.stableLeadEnd
                ? { stableLeadEnd: options.stableLeadEnd }
                : {}),
              ...(options?.reasoningTask
                ? { reasoningTask: options.reasoningTask }
                : {}),
            },
          );
        const isOpeningTurn =
          options?.warmOpeningPrefix === true &&
          input.messages.length === 2 &&
          input.messages[0]?.role === "system" &&
          input.messages[1]?.role === "user";
        const response = isOpeningTurn
          ? await withWarmOpeningPrefix(
              client,
              JSON.stringify([
                conversationKey ?? "",
                options?.stableSystem ?? input.messages[0]?.content ?? "",
                options?.stableLead ?? "",
              ]),
              {
                signal: input.signal,
                onStreamEvent: input.onStreamEvent,
              },
              send,
            )
          : await send();
        if (
          (!response.toolCalls || response.toolCalls.length === 0) &&
          response.content &&
          options?.contentToToolCalls
        ) {
          const toolCalls = options.contentToToolCalls(response.content);
          // The content became the call; keeping both replays it twice.
          if (toolCalls) return { ...response, content: "", toolCalls };
        }
        return response;
      } catch (error) {
        if (!options?.preventRuntimeRetries) throw error;
        throw new AgentTaskNonRetryableProviderError(
          error instanceof Error ? error.message : "Provider request failed",
          { cause: error },
        );
      }
    },
  };
}

export function zodIssues(error: z.ZodError): AgentTaskValidationIssue[] {
  return error.issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    path: issue.path,
  }));
}
