import { AsyncLocalStorage } from "node:async_hooks";
import type {
  ModelRequestUsage,
  ModelTokenUsage,
  ModelUsageTotals,
} from "@nestor/contracts";

type State = ModelUsageTotals & { reported: number };
const scopes = new AsyncLocalStorage<State>();

export interface ModelUsageContext {
  searchId?: string | null;
  siteId?: number | null;
  jobId?: number | null;
  applicationId?: number | null;
  purpose?: string | null;
}

export type ModelUsageSink = (
  event: ModelRequestUsage,
  context: ModelUsageContext,
) => void;

const usageContexts = new AsyncLocalStorage<ModelUsageContext>();
const usageSinks = new Set<ModelUsageSink>();

export function parseUsageSiteId(
  value: string | number | null | undefined,
): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Runs `work` with inherited attribution metadata for durable `ai_usage` logging. */
export function withModelUsageContext<T>(
  patch: Partial<ModelUsageContext>,
  work: () => T,
): T {
  const parent = usageContexts.getStore() ?? {};
  const next: ModelUsageContext = { ...parent };
  if (patch.searchId !== undefined) next.searchId = patch.searchId;
  if (patch.siteId !== undefined) next.siteId = patch.siteId;
  if (patch.jobId !== undefined) next.jobId = patch.jobId;
  if (patch.applicationId !== undefined)
    next.applicationId = patch.applicationId;
  if (patch.purpose !== undefined) next.purpose = patch.purpose;
  return usageContexts.run(next, work);
}

export function getModelUsageContext(): ModelUsageContext {
  return usageContexts.getStore() ?? {};
}

/**
 * The label a request's console and trace records carry. Work recorded under
 * its own `ai_usage` purpose (a reply check on the apply model, for example)
 * leads with that purpose, so the logs name the same work the database does;
 * the operation label (reasoning task and tool names) follows it.
 */
export function scopedModelRequestPurpose(
  operation: string | undefined,
): string | undefined {
  const scoped = getModelUsageContext().purpose?.trim();
  if (!scoped) return operation;
  const label = operation?.trim();
  if (!label) return scoped;
  return label.split(":", 1)[0] === scoped ? label : `${scoped}:${label}`;
}

/** Registers a non-blocking global sink for every completed/failed/cancelled model request. */
export function registerModelUsageSink(sink: ModelUsageSink): () => void {
  usageSinks.add(sink);
  return () => {
    usageSinks.delete(sink);
  };
}

/** Dispatches one model request usage event to registered sinks without ever throwing. */
export function emitModelUsageEvent(event: ModelRequestUsage): void {
  if (usageSinks.size === 0) return;
  const context = getModelUsageContext();
  for (const sink of [...usageSinks]) {
    try {
      sink(event, context);
    } catch {
      // Usage sinks are strictly non-blocking and must never fail a model request.
    }
  }
}

export function createModelUsageRecorder() {
  const state: State = {
    calls: 0,
    reported: 0,
    unreportedCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
  };
  return {
    run: <T>(work: () => Promise<T>): Promise<T> => scopes.run(state, work),
    snapshot: (): ModelUsageTotals => ({
      calls: state.calls,
      unreportedCalls: state.calls - state.reported,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      cachedInputTokens: state.cachedInputTokens,
      reasoningTokens: state.reasoningTokens,
      ...(state.estimated ? { estimated: { ...state.estimated } } : {}),
    }),
  };
}
export const hasModelUsageScope = () => scopes.getStore() !== undefined;
export function recordModelRequestAttempt(): void {
  const state = scopes.getStore();
  if (state) state.calls++;
}
export function recordModelRequestUsage(usage: ModelTokenUsage): void {
  const state = scopes.getStore();
  if (!state) return;
  if (!usage.estimated) state.reported++;
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cachedInputTokens",
    "reasoningTokens",
  ] as const)
    state[key] += usage[key];
  if (usage.estimated) {
    const before = state.estimated;
    state.estimated = {
      ...usage.estimated,
      calls: (before?.calls ?? 0) + usage.estimated.calls,
      inputTokens: (before?.inputTokens ?? 0) + usage.estimated.inputTokens,
      outputTokens: (before?.outputTokens ?? 0) + usage.estimated.outputTokens,
    };
  }
}
