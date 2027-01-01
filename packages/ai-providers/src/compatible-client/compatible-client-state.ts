import { createHash } from "node:crypto";
import { AgentProviderStatusSchema } from "@nestor/contracts";
import {
  OpenAiCompatibleJobFinderAiClientOptionsSchema,
  type ChatWithToolsOptions,
  type OpenAiCompatibleJobFinderAiClientOptions,
} from "../shared";
import { buildModelRequestBody } from "../transport/model-request-body";
import {
  buildModelUrl,
  resolveModelContextWindowTokens,
  type ModelReasoningTask,
} from "../transport/model-route-options";
import { extractModelJsonFromPayload } from "../transport/model-payload-normalization";
import {
  type ModelApiMode,
  type ModelReasoningEffort,
} from "../provider-routing/default-model-route";
import {
  type ModelRequestResilienceOptions,
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "../transport/model-request-transport";
import {
  compactOpenAiCompatibleUserPayload,
  type OpenAiCompatibleJsonOperation,
} from "../request-compaction/model-payload-compaction";
import {
  buildModelRequestHeaders,
  openAiPromptCacheKey,
  createInstanceConversationKey,
} from "../model-requests/model-request-identity";
import { normalizeTimeoutLikeError } from "./provider-timeouts";
import { isStableFitRoute } from "./environment-fit-and-browser";

export function createCompatibleClientState(
  options: OpenAiCompatibleJobFinderAiClientOptions,
) {
  const configuredOptions =
    OpenAiCompatibleJobFinderAiClientOptionsSchema.safeParse(options);
  const validatedOptions = configuredOptions.success
    ? configuredOptions.data
    : null;
  // One window for status, request compaction, and page extraction.
  const modelContextWindowTokens = resolveModelContextWindowTokens(
    validatedOptions?.model,
    validatedOptions?.contextWindowTokens,
  );
  const agentReasoningEffort =
    validatedOptions?.agentReasoningEffort ?? validatedOptions?.reasoningEffort;
  function reasoningEffortFor(
    task: ModelReasoningTask | undefined,
  ): ModelReasoningEffort | undefined {
    if (!task) return agentReasoningEffort;
    const configured = validatedOptions?.taskReasoningEfforts?.[task];
    if (configured) return configured;
    return validatedOptions?.reasoningEffort ?? agentReasoningEffort;
  }
  const status = AgentProviderStatusSchema.parse({
    kind: "openai_compatible",
    ready: configuredOptions.success,
    label: validatedOptions?.label ?? "AI resume agent",
    model: validatedOptions?.model ?? null,
    baseUrl: validatedOptions?.baseUrl ?? null,
    modelContextWindowTokens: configuredOptions.success
      ? modelContextWindowTokens
      : null,
    reservedHeadroomTokens: null,
    requestTimeoutMs: configuredOptions.success
      ? (validatedOptions?.requestTimeoutMs ?? null)
      : null,
    detail: configuredOptions.success
      ? "The configured AI provider handles resume extraction and tailoring. Structured JSON outputs are validated locally before they affect Job Finder state."
      : "The configured AI provider settings are invalid. Check the model and base URL before enabling model-backed resume extraction.",
  });

  // Precompute constant route metadata once per client instance instead of
  // hashing and building the model URL on every turn.
  const configuredApiMode: ModelApiMode =
    validatedOptions?.apiMode ?? "chat_completions";
  const configuredModelUrl = validatedOptions
    ? buildModelUrl(validatedOptions.baseUrl, configuredApiMode)
    : null;
  const configuredContinuationRoute =
    validatedOptions && configuredModelUrl
      ? createHash("sha256")
          .update(
            JSON.stringify([
              configuredModelUrl,
              validatedOptions.model,
              configuredApiMode,
            ]),
          )
          .digest("hex")
      : "";

  // Requests that belong to no product conversation share one id per client
  // instance, so even background work is attributable and cacheable.
  const instanceConversationKey = createInstanceConversationKey();
  const resilience: ModelRequestResilienceOptions = {
    idleTimeoutMs: validatedOptions?.idleTimeoutMs,
    streaming: validatedOptions?.streaming,
    retryBaseDelayMs: validatedOptions?.retryBaseDelayMs,
  };

  // Give the provider one completed request to write its prompt cache before
  // parallel fan-out requests with the same prefix run (matches #563).
  // Bounded so a retrying or stalled lead never stalls followers indefinitely,
  // while covering normal 15–35s extraction/resume lead turns, and emits
  // provider_wait so caller idle timers never time out while queued.
  const WARM_CACHE_MAX_WAIT_MS = 45_000;
  type ExtractionCacheWave = {
    ready: Promise<void>;
    active: number;
    warmedInnerKeys: Set<string>;
  };
  const extractionCacheWaves = new Map<string, ExtractionCacheWave>();
  async function withWarmExtractionCache<T>(
    key: string,
    signal: AbortSignal | undefined,
    send: (wave: ExtractionCacheWave, timedOut: boolean) => Promise<T>,
    options?: {
      onStreamEvent?: ChatWithToolsOptions["onStreamEvent"];
      maxWaitMs?: number;
    },
  ): Promise<T> {
    signal?.throwIfAborted();
    const first = extractionCacheWaves.get(key);
    let release: (() => void) | undefined;
    const wave: ExtractionCacheWave = first ?? {
      ready: new Promise<void>((resolve) => {
        release = resolve;
      }),
      active: 0,
      warmedInnerKeys: new Set(),
    };
    if (!first) extractionCacheWaves.set(key, wave);
    wave.active++;
    try {
      if (first) {
        const waitMs = options?.maxWaitMs ?? WARM_CACHE_MAX_WAIT_MS;
        options?.onStreamEvent?.({ type: "provider_wait", delayMs: waitMs });
        let waitTimer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        let timedOut = false;
        try {
          const racers: Array<Promise<void>> = [
            wave.ready,
            new Promise<void>((resolve) => {
              waitTimer = setTimeout(() => {
                timedOut = true;
                resolve();
              }, waitMs);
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
        options?.onStreamEvent?.({ type: "attempt_started", attempt: 0 });
        return await send(wave, timedOut);
      }
      return await send(wave, false);
    } finally {
      release?.();
      if (--wave.active === 0) extractionCacheWaves.delete(key);
    }
  }

  async function fetchModelJson(
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      onStreamEvent?: ChatWithToolsOptions["onStreamEvent"];
      /** Which conversation this request continues; see model-request-identity. */
      conversationKey?: string;
      /** Overrides the client's effort for this one request. */
      reasoningEffort?: ModelReasoningEffort | undefined;
      jsonSchema?: { name: string; schema: Record<string, unknown> };
      promptCache?: {
        stableSystem?: string;
        stableLead?: string;
        stableLeadEnd?: string;
      };
      preserveFullPayload?: boolean;
    },
  ): Promise<unknown> {
    if (!validatedOptions) {
      throw new Error(
        "The configured AI provider settings are invalid. Check the model and base URL before making model requests.",
      );
    }

    const timeoutMs = options?.timeoutMs ?? validatedOptions.requestTimeoutMs;
    const compactedUserPayload = compactOpenAiCompatibleUserPayload({
      operation,
      modelContextWindowTokens,
      systemPrompt,
      userPayload,
      // Column names and row positions must survive together, and search
      // results chunks must never be silently truncated to 600 chars on small
      // context routes (they fail closed so the caller splits them intact).
      preserveFullPayload:
        options?.preserveFullPayload ?? operation === "judgeJobFits",
    });

    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const apiMode = validatedOptions.apiMode ?? "chat_completions";
    try {
      const url = buildModelUrl(validatedOptions.baseUrl, apiMode);
      const conversationKey =
        options?.conversationKey ?? instanceConversationKey;
      // Streaming, idle reconnects, and retries live in model-request-transport
      // without total time budgets or fixed attempt caps (ADR 0079).
      const payload = await performModelRequest({
        purpose: operation,
        url,
        headers: buildModelRequestHeaders({
          apiKey: validatedOptions.apiKey,
          baseUrl: validatedOptions.baseUrl,
          conversationKey,
        }),
        body: buildModelRequestBody({
          apiMode,
          model: validatedOptions.model,
          // Muse's Responses route defaults to temperature 1. Fit verdicts
          // should repeat for the same facts. This route accepts zero even
          // with reasoning enabled; other model routes may reject it.
          ...((operation === "judgeJobFits" || operation === "assessJobFit") &&
          isStableFitRoute({ ...validatedOptions, apiMode })
            ? { temperature: 0 }
            : {}),
          reasoningEffort:
            options?.reasoningEffort ?? validatedOptions.reasoningEffort,
          reasoningSummary: resilience.streaming !== false,
          jsonOutput: true,
          jsonSchema: options?.jsonSchema,
          ...(options?.promptCache
            ? {
                ...options.promptCache,
                oneShot: true,
                promptCacheKey: openAiPromptCacheKey(
                  url,
                  apiMode,
                  conversationKey,
                ),
              }
            : {}),
          messages: [
            {
              role: "system",
              content: /\bjson\b/i.test(systemPrompt)
                ? systemPrompt
                : `${systemPrompt}\nReturn JSON only.`,
            },
            {
              role: "user",
              content: JSON.stringify(compactedUserPayload),
            },
          ],
        }),
        apiMode,
        ...resilience,
        modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
          reasoningSummary: resilience.streaming !== false,
          idleTimeoutMs: resilience.idleTimeoutMs,
        }),
        signal: options?.signal,
        onStreamEvent: options?.onStreamEvent,
      });
      return extractModelJsonFromPayload(payload);
    } catch (error) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      throw normalizeTimeoutLikeError(error, timeoutMs);
    }
  }
  return {
    fetchModelJson,
    validatedOptions,
    status,
    reasoningEffortFor,
    withWarmExtractionCache,
    modelContextWindowTokens,
    configuredApiMode,
    configuredModelUrl,
    resilience,
    instanceConversationKey,
    configuredContinuationRoute,
  };
}

export type CompatibleClientState = ReturnType<
  typeof createCompatibleClientState
>;
