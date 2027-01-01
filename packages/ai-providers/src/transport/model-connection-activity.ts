import {
  isModelStreamProgress,
  type ModelIdleReason,
  ModelTurnTimeoutError,
} from "@nestor/agent-runtime";
import { recordModelRequestProgress } from "../model-requests/model-request-events";
import type {
  ModelStreamEvent,
  PerformModelRequestInput,
} from "./model-request-options";
import { isEventStream } from "./model-response-stream";

export function observeModelConnection(
  input: PerformModelRequestInput,
  fetchImpl: typeof fetch,
  streaming: boolean,
  socketIdleMs: number,
  traceId: string | null,
) {
  const attemptController = new AbortController();
  let abortOrigin: "transport_idle" | "caller_stop" | "outer_idle" | null =
    null;
  let idleReason: ModelIdleReason | null = null;
  let headersReceivedAtMs: number | null = null;
  let firstByteAtMs: number | null = null;
  let lastByteAtMs: number | null = null;
  let firstModelDeltaAtMs: number | null = null;
  let lastModelDeltaAtMs: number | null = null;
  let maxInterDeltaMs: number | null = null;
  let modelProgressIdleMs: number | null = null;
  let heartbeatCount = 0;
  let socketIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let modelProgressIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSocketActivityAt = Date.now();
  let lastModelProgressAt = Date.now();
  const clearIdleTimers = () => {
    clearTimeout(socketIdleTimer);
    socketIdleTimer = undefined;
    clearTimeout(modelProgressIdleTimer);
    modelProgressIdleTimer = undefined;
  };
  const scheduleDeadlineTimer = (
    delay: number | null,
    reason: ModelIdleReason,
    getLastAt: () => number,
    setTimer: (t: ReturnType<typeof setTimeout> | undefined) => void,
  ) => {
    if (
      delay === null ||
      !Number.isFinite(delay) ||
      attemptController.signal.aborted
    ) {
      setTimer(undefined);
      return;
    }
    const fire = () => {
      if (attemptController.signal.aborted) {
        setTimer(undefined);
        return;
      }
      const remaining = delay - (Date.now() - getLastAt());
      if (remaining > 0) {
        setTimer(setTimeout(fire, remaining));
        return;
      }
      abortOrigin = "transport_idle";
      idleReason = reason;
      clearIdleTimers();
      attemptController.abort();
    };
    setTimer(setTimeout(fire, delay));
  };
  const armSocketIdle = () => {
    lastSocketActivityAt = Date.now();
    if (socketIdleTimer === undefined) {
      scheduleDeadlineTimer(
        socketIdleMs,
        "socket_silence",
        () => lastSocketActivityAt,
        (timer) => {
          socketIdleTimer = timer;
        },
      );
    }
  };
  const armModelProgressIdle = () => {
    lastModelProgressAt = Date.now();
    if (modelProgressIdleTimer === undefined && modelProgressIdleMs !== null) {
      scheduleDeadlineTimer(
        modelProgressIdleMs,
        "no_model_progress",
        () => lastModelProgressAt,
        (timer) => {
          modelProgressIdleTimer = timer;
        },
      );
    }
  };
  const onCallerAbort = () => {
    abortOrigin ??=
      input.signal?.reason instanceof ModelTurnTimeoutError
        ? input.signal.reason.origin
        : "caller_stop";
    clearIdleTimers();
    attemptController.abort();
  };
  input.signal?.addEventListener("abort", onCallerAbort, { once: true });
  if (input.signal?.aborted) onCallerAbort();

  const onModelEvent = (event: ModelStreamEvent) => {
    if (attemptController.signal.aborted) return;
    if (isModelStreamProgress(event)) {
      recordModelRequestProgress(input);
      armModelProgressIdle();
      if (traceId) {
        const at = Date.now();
        firstModelDeltaAtMs ??= at;
        if (lastModelDeltaAtMs !== null)
          maxInterDeltaMs = Math.max(
            maxInterDeltaMs ?? 0,
            at - lastModelDeltaAtMs,
          );
        lastModelDeltaAtMs = at;
      }
    }
    input.onStreamEvent?.(event);
  };
  let countHeartbeats = false;
  let atLineStart = true;
  const onBytes = (bytes: Uint8Array) => {
    if (!bytes.byteLength) return;
    armSocketIdle();
    if (!traceId) return;
    lastByteAtMs = Date.now();
    firstByteAtMs ??= lastByteAtMs;
    if (!countHeartbeats) return;
    // Count SSE comment lines even when the colon or newline crosses chunks.
    for (let offset = 0; offset < bytes.length; ) {
      if (atLineStart && bytes[offset] === 0x3a) heartbeatCount++;
      const newline = bytes.indexOf(0x0a, offset);
      atLineStart = newline !== -1;
      if (newline === -1) break;
      offset = newline + 1;
    }
  };
  const fetchWithActivity: typeof fetch = async (url, init) => {
    attemptController.signal.throwIfAborted();
    const response = await fetchImpl(url, init);
    headersReceivedAtMs = Date.now();
    armSocketIdle();
    const eventStream = isEventStream(response);
    countHeartbeats = Boolean(traceId) && eventStream;
    if (streaming && response.ok && eventStream && response.body) {
      modelProgressIdleMs = input.modelProgressIdleTimeoutMs ?? null;
      armModelProgressIdle();
    }
    return response;
  };

  return {
    attemptController,
    clearIdleTimers,
    armSocketIdle,
    onCallerAbort,
    onModelEvent,
    onBytes,
    fetchWithActivity,
    get abortOrigin() {
      return abortOrigin;
    },
    get idleReason() {
      return idleReason;
    },
    get modelProgressIdleMs() {
      return modelProgressIdleMs;
    },
    connectionTimings: () => ({
      headersReceivedAtMs,
      firstByteAtMs,
      lastByteAtMs,
      firstModelDeltaAtMs,
      lastModelDeltaAtMs,
      maxInterDeltaMs,
      socketIdleMs,
      modelProgressIdleMs,
      idleReason,
      heartbeatCount,
      abortOrigin,
    }),
  };
}
