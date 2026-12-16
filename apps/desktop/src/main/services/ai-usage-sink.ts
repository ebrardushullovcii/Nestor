import {
  registerModelUsageSink,
  type ModelUsageContext,
} from "@nestor/ai-providers/model-usage-scope";
import {
  estimateAiUsageCostUsd,
  type AiUsageStatus,
  type ModelRequestUsage,
} from "@nestor/contracts";
import { createAiUsageStore, type JobStore } from "@nestor/db/job-store";

let unregisterSink: (() => void) | null = null;

function mapOutcomeToStatus(
  outcome: ModelRequestUsage["outcome"],
): AiUsageStatus {
  if (outcome === "completed") return "ok";
  if (outcome === "cancelled") return "cancelled";
  return "error";
}

function parseTimestampMs(iso: string | undefined): number {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Date.now();
}

function clampText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

function normalizeUsagePurpose(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "unspecified";
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex > 0) {
    const head = trimmed.slice(0, colonIndex).trim();
    if (head.toLowerCase() === "chat") return "assistant_chat";
    if (head) return clampText(head, 240);
  }
  return clampText(trimmed, 240);
}

export function buildAiUsageRecordFromEvent(
  event: ModelRequestUsage,
  context: ModelUsageContext,
) {
  const purpose = normalizeUsagePurpose(
    context.purpose?.trim() || event.purpose || "unspecified",
  );
  const estimatedCostUsd = estimateAiUsageCostUsd({
    provider: event.provider,
    model: event.model,
    inputTokens: event.inputTokens,
    cachedInputTokens: event.cachedInputTokens,
    cacheWriteInputTokens: event.cacheWriteInputTokens,
    outputTokens: event.outputTokens,
    providerReportedCostUsd: event.providerReportedCostUsd,
  });
  return {
    requestId: clampText(event.requestId || "unknown", 200),
    attempt: Math.max(1, event.attempt),
    createdAt: parseTimestampMs(event.finishedAt || event.startedAt),
    purpose,
    provider: clampText(event.provider || "unknown", 300),
    model: clampText(event.model || "unknown", 200),
    reasoningEffort: event.reasoningEffort
      ? clampText(event.reasoningEffort, 40)
      : null,
    inputTokens: event.inputTokens,
    cachedInputTokens: event.cachedInputTokens,
    outputTokens: event.outputTokens,
    reasoningTokens: event.reasoningTokens,
    estimatedCostUsd,
    searchId: context.searchId ? clampText(context.searchId, 120) : null,
    siteId: context.siteId ?? null,
    jobId: context.jobId ?? null,
    applicationId: context.applicationId ?? null,
    status: mapOutcomeToStatus(event.outcome),
  };
}

/**
 * Attaches the global non-blocking SQLite usage sink to `store`.
 * Safe to call repeatedly; replaces any prior attachment cleanly.
 */
export function attachAiUsageSink(store: JobStore): () => void {
  unregisterSink?.();
  const usageStore = createAiUsageStore(store);
  const detach = registerModelUsageSink((event, context) => {
    if (!store.db.isOpen) return;
    try {
      usageStore.record(buildAiUsageRecordFromEvent(event, context));
    } catch {
      // Usage persistence must never block or fail a live model call.
    }
  });
  unregisterSink = detach;
  return detach;
}

export function detachAiUsageSink(): void {
  unregisterSink?.();
  unregisterSink = null;
}
