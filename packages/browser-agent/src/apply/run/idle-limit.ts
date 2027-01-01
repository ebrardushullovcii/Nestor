// Outer silence bound for waits the model transport does not manage (cleanup,
// a client without a streamed transport). Once a streamed request starts, the
// transport owns liveness: 90s without model progress on reasoning-summary
// streams reconnects the turn even while SSE heartbeats keep the socket busy
// (ai-providers REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS).
export const APPLY_MODEL_IDLE_TIMEOUT_MS = 300_000;
