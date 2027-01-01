import type {
  ModelTurnConnection,
  ModelTurnStreamEvent,
} from "@nestor/agent-runtime";
import type { ModelApiMode } from "../provider-routing/default-model-route";
import type { ModelRequestUsage } from "@nestor/contracts";

/**
 * Model-progress idle for a streamed request that asks for reasoning
 * summaries (ADR 0079 mechanic 5). Summaries and answer deltas keep arriving
 * while the model works, so a stream with no model progress for 90s has
 * stalled even if SSE heartbeats keep the socket busy; the transport
 * reconnects it. The socket clock keeps its own interval, and a stream that
 * keeps progressing has no total time limit.
 */
const REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS = 90_000;

/**
 * The model-progress idle interval for one request: an explicit progress
 * override first, then (for reasoning-summary streams) an explicit
 * connection-idle override, else 90s. Routes without reasoning summaries
 * keep the socket clock alone.
 */
export function resolveModelProgressIdleTimeoutMs(input: {
  reasoningSummary: boolean;
  idleTimeoutMs?: number | undefined;
  modelProgressIdleTimeoutMs?: number | undefined;
}): number | undefined {
  if (input.modelProgressIdleTimeoutMs !== undefined)
    return input.modelProgressIdleTimeoutMs;
  if (!input.reasoningSummary) return undefined;
  return (
    input.idleTimeoutMs ?? REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS
  );
}

export type ModelRequestRetryReason =
  | "network"
  | "idle_timeout"
  | "incomplete_stream"
  | "http_status"
  | "transient_message";

export type ModelRequestEvent =
  | { type: "attempt_started"; attempt: number }
  | { type: "waiting"; delayMs: number }
  | {
      type: "retry_scheduled";
      attempt: number;
      delayMs: number;
      reason: ModelRequestRetryReason;
      detail: string;
    };

/**
 * What a streamed answer looks like while it arrives, normalized across
 * Chat Completions and Responses. Text deltas belong to one attempt: a
 * retried attempt starts with `attempt_started` and its text replaces the
 * earlier partial text rather than extending it.
 */
export type ModelStreamEvent = ModelTurnStreamEvent;

export interface ModelRequestResilienceOptions {
  /** Longest gap without connection activity before an attempt is presumed dead. */
  idleTimeoutMs?: number | undefined;
  /** Send `stream: true` and read server-sent events. Default true. */
  streaming?: boolean | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
}

export interface PerformModelRequestInput extends ModelRequestResilienceOptions {
  /** Longest gap in model output after successful SSE response headers. */
  modelProgressIdleTimeoutMs?: number | undefined;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  apiMode: ModelApiMode;
  purpose?: string | undefined;
  onUsage?: ((usage: ModelRequestUsage) => void) | undefined;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  onEvent?: ((event: ModelRequestEvent) => void) | undefined;
  /** Normalized deltas as a streamed answer arrives (see ModelStreamEvent). */
  onStreamEvent?: ((event: ModelStreamEvent) => void) | undefined;
  connection?: ModelTurnConnection | undefined;
}

export function parseConfiguredBoolean(
  value: string | undefined,
): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return undefined;
}

export function parseConfiguredPositiveInteger(
  value: string | undefined,
  minimum = 1,
): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : undefined;
}
