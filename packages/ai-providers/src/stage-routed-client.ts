import type {
  AiApiMode,
  AiProviderQuotaSnapshot,
  AiRoutingStage,
  TestAiConnectionResult,
} from "@nestor/contracts";
import {
  AiProviderNotConfiguredError,
  describeAiAccessFailure,
  isAccountQuotaRefusal,
  parseAdvisedRetryAfterMs,
} from "./ai-provider-access-state";
import {
  buildModelRequestHeaders,
  JOB_FINDER_MODEL_CLIENT_USER_AGENT,
} from "./model-request-identity";
import { getModelUsageContext } from "./model-usage-scope";
import {
  createBrowserVisualAnalysisProviderFromEnvironment,
  type BrowserVisualAnalysisProvider,
} from "./browser-visual-analysis";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import { buildModelUrl } from "./openai-compatible-transport";
import type {
  ChatWithToolsOptions,
  JobFinderAiClient,
} from "./shared";
import {
  buildEnvForResolvedAiRoute,
  type ResolvedAiRouteConfig,
  type StageRoutedClientResolution,
} from "./route-env";

export {
  buildEnvForResolvedAiRoute,
  type ResolvedAiRouteConfig,
  type StageRoutedClientResolution,
};

function classifyChatWithToolsStage(
  options: ChatWithToolsOptions | undefined,
): AiRoutingStage | null {
  switch (options?.reasoningTask) {
    case "search":
    case "listing_screen":
    case "page_read":
    case "listing_read":
      return "discovery";
    case "fit_batch":
      return "fit";
    case "resume_writer":
    case "resume_import":
    case "claim_check":
      return "writing";
    case "apply":
      return "apply";
    default:
      break;
  }
  const hint = (
    getModelUsageContext().purpose ??
    options?.conversationKey ??
    ""
  )
    .trim()
    .toLowerCase();
  if (!hint) return null;
  if (hint === "apply" || hint.startsWith("apply")) return "apply";
  if (hint === "fit_batch" || hint === "fit" || hint.startsWith("fit")) {
    return "fit";
  }
  if (
    hint === "resume_writer" ||
    hint === "resume_import" ||
    hint === "claim_check" ||
    hint.includes("resume")
  ) {
    return "writing";
  }
  if (
    hint === "search" ||
    hint === "listing_screen" ||
    hint === "page_read" ||
    hint.includes("extract") ||
    hint.includes("listing")
  ) {
    return "discovery";
  }
  if (hint === "assistant" || hint.startsWith("assistant") || hint === "chat") {
    return "assistant";
  }
  return null;
}

interface CachedBundle {
  fingerprint: string;
  primary: JobFinderAiClient;
  browserVisual: BrowserVisualAnalysisProvider;
  stages: Partial<Record<AiRoutingStage, JobFinderAiClient>>;
}

/**
 * Live-resolving Job Finder AI client that respects in-app provider and
 * per-stage routing changes immediately without restarting the desktop app.
 */
export function createDynamicStageRoutedJobFinderAiClient(
  resolve: () => StageRoutedClientResolution,
): JobFinderAiClient {
  let cached: CachedBundle | null = null;

  const current = (): CachedBundle => {
    const resolution = resolve();
    if (cached && cached.fingerprint === resolution.fingerprint) {
      return cached;
    }
    const primaryEnv = resolution.useLegacyEnvClient
      ? resolution.baseEnv
      : buildEnvForResolvedAiRoute(resolution.baseEnv, resolution.primary);
    const primary = createJobFinderAiClientFromEnvironment(primaryEnv);
    const browserVisual =
      createBrowserVisualAnalysisProviderFromEnvironment(primaryEnv);
    const stages: Partial<Record<AiRoutingStage, JobFinderAiClient>> = {};
    for (const stage of [
      "discovery",
      "fit",
      "writing",
      "apply",
      "assistant",
    ] as const) {
      const stageRoute = resolution.stages[stage];
      if (!stageRoute) continue;
      stages[stage] = createJobFinderAiClientFromEnvironment(
        buildEnvForResolvedAiRoute(resolution.baseEnv, stageRoute, stage),
      );
    }
    cached = {
      fingerprint: resolution.fingerprint,
      primary,
      browserVisual,
      stages,
    };
    return cached;
  };

  const clientFor = (stage?: AiRoutingStage | null): JobFinderAiClient => {
    const bundle = current();
    return (stage ? bundle.stages[stage] : undefined) ?? bundle.primary;
  };

  return {
    getStatus: (stage) => clientFor(stage).getStatus(),
    extractProfileFromResume: (input) =>
      clientFor("writing").extractProfileFromResume(input),
    extractResumeImportStage: (input) =>
      clientFor("writing").extractResumeImportStage(input),
    adjudicateResumeImportCandidates: (input) => {
      const target = clientFor("writing");
      return target.adjudicateResumeImportCandidates
        ? target.adjudicateResumeImportCandidates(input)
        : Promise.resolve({ candidates: [], notes: [], warnings: [] });
    },
    createResumeDraft: (input) => clientFor("writing").createResumeDraft(input),
    reviseResumeDraft: (input) => clientFor("writing").reviseResumeDraft(input),
    reviseCandidateProfile: (input) =>
      clientFor("assistant").reviseCandidateProfile(input),
    tailorResume: (input) => clientFor("writing").tailorResume(input),
    assessJobFit: (input) => clientFor("fit").assessJobFit(input),
    judgeJobFits: (input) => {
      const target = clientFor("fit");
      return target.judgeJobFits
        ? target.judgeJobFits(input)
        : Promise.resolve([]);
    },
    checkResumeClaims: (input) => {
      const target = clientFor("writing");
      return target.checkResumeClaims
        ? target.checkResumeClaims(input)
        : Promise.resolve([]);
    },
    extractJobsFromPage: (input) =>
      clientFor("discovery").extractJobsFromPage(input),
    analyzeBrowserVisualSnapshot: (input) => {
      const bundle = current();
      if (bundle.primary.analyzeBrowserVisualSnapshot) {
        return bundle.primary.analyzeBrowserVisualSnapshot(input);
      }
      return bundle.browserVisual.analyzeBrowserVisualSnapshot(input);
    },
    chatWithTools: (messages, tools, options) => {
      const stage = classifyChatWithToolsStage(options);
      const target = clientFor(stage);
      if (!target.chatWithTools) {
        if (target.getStatus().kind === "deterministic") {
          return Promise.reject(new AiProviderNotConfiguredError());
        }
        return Promise.reject(
          new Error("The active AI provider does not support tool calls."),
        );
      }
      return target.chatWithTools(messages, tools, options);
    },
  };
}

function extractErrorDetails(rawBody: string): {
  message: string;
  code: string | null;
} {
  const trimmed = rawBody.trim();
  if (!trimmed) return { message: "", code: null };
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown; code?: unknown; type?: unknown };
      message?: unknown;
      code?: unknown;
    };
    const message =
      typeof parsed.error?.message === "string"
        ? parsed.error.message.trim()
        : typeof parsed.message === "string"
          ? parsed.message.trim()
          : trimmed;
    const code =
      typeof parsed.error?.code === "string"
        ? parsed.error.code.trim()
        : typeof parsed.error?.type === "string"
          ? parsed.error.type.trim()
          : typeof parsed.code === "string"
            ? parsed.code.trim()
            : null;
    return { message: message.slice(0, 300), code };
  } catch {
    return { message: trimmed.slice(0, 300), code: null };
  }
}

function redactSecretText(raw: string, apiKey: string): string {
  let sanitized = raw;
  if (apiKey.length >= 4) {
    sanitized = sanitized.replaceAll(apiKey, "[redacted]");
  }
  sanitized = sanitized
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/giu, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|ak|pk)-[A-Za-z0-9_-]{8,}\b/gu, "[redacted]");
  return sanitized.trim().slice(0, 300);
}

function hasValidProtocolCompletion(
  payload: unknown,
  apiMode: AiApiMode,
): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  if (apiMode === "chat_completions") {
    return Array.isArray(record.choices);
  }
  if (apiMode === "responses") {
    return (
      Array.isArray(record.output) ||
      typeof record.output_text === "string" ||
      record.object === "response"
    );
  }
  return Array.isArray(record.content) || record.type === "message";
}

function parseNonNegativeFloat(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function parseNonNegativeInt(value: unknown): number | null {
  const num = parseNonNegativeFloat(value);
  return num === null ? null : Math.round(num);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatCompactUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function extractProviderQuotaSnapshot(
  parsedBody: unknown,
  headers: Headers,
): AiProviderQuotaSnapshot | null {
  const body = asObject(parsedBody);
  const usage = asObject(body?.usage);
  const opencode = asObject(usage?.opencode);
  const allowanceObj = asObject(opencode?.allowance);

  const billingSource =
    typeof opencode?.billing_source === "string" &&
    opencode.billing_source.trim()
      ? opencode.billing_source.trim()
      : null;

  const remainingUsd =
    parseNonNegativeFloat(opencode?.remaining_allowance) ??
    parseNonNegativeFloat(opencode?.allowance_remaining) ??
    parseNonNegativeFloat(opencode?.remaining_usd) ??
    parseNonNegativeFloat(allowanceObj?.remaining) ??
    parseNonNegativeFloat(allowanceObj?.remaining_usd) ??
    parseNonNegativeFloat(headers.get("x-opencode-allowance-remaining")) ??
    parseNonNegativeFloat(headers.get("x-credit-remaining")) ??
    null;

  const limitUsd =
    parseNonNegativeFloat(opencode?.allowance_limit) ??
    parseNonNegativeFloat(opencode?.limit_usd) ??
    parseNonNegativeFloat(allowanceObj?.limit) ??
    parseNonNegativeFloat(allowanceObj?.limit_usd) ??
    parseNonNegativeFloat(headers.get("x-opencode-allowance-limit")) ??
    null;

  const usedUsd =
    parseNonNegativeFloat(opencode?.allowance_used) ??
    parseNonNegativeFloat(opencode?.used_usd) ??
    parseNonNegativeFloat(allowanceObj?.used) ??
    parseNonNegativeFloat(allowanceObj?.used_usd) ??
    null;

  const requestAllowanceUsd =
    parseNonNegativeFloat(opencode?.allowance) ??
    parseNonNegativeFloat(opencode?.list_cost) ??
    parseNonNegativeFloat(usage?.cost) ??
    null;

  const rateLimitRemainingRequests = parseNonNegativeInt(
    headers.get("x-ratelimit-remaining-requests"),
  );
  const rateLimitLimitRequests = parseNonNegativeInt(
    headers.get("x-ratelimit-limit-requests"),
  );
  const rateLimitRemainingTokens = parseNonNegativeInt(
    headers.get("x-ratelimit-remaining-tokens"),
  );
  const rateLimitLimitTokens = parseNonNegativeInt(
    headers.get("x-ratelimit-limit-tokens"),
  );

  const hasAnySignal =
    billingSource !== null ||
    remainingUsd !== null ||
    limitUsd !== null ||
    usedUsd !== null ||
    requestAllowanceUsd !== null ||
    rateLimitRemainingRequests !== null ||
    rateLimitRemainingTokens !== null;

  if (!hasAnySignal) return null;

  const parts: string[] = [];
  if (billingSource) {
    parts.push(`Plan: ${billingSource}`);
  }
  if (remainingUsd !== null && limitUsd !== null) {
    parts.push(
      `${formatCompactUsd(remainingUsd)} remaining of ${formatCompactUsd(limitUsd)}`,
    );
  } else if (remainingUsd !== null) {
    parts.push(`${formatCompactUsd(remainingUsd)} remaining`);
  } else if (usedUsd !== null && limitUsd !== null) {
    parts.push(
      `${formatCompactUsd(Math.max(0, limitUsd - usedUsd))} remaining of ${formatCompactUsd(limitUsd)}`,
    );
  } else if (requestAllowanceUsd !== null) {
    parts.push(`Probe cost: ${formatCompactUsd(requestAllowanceUsd)}`);
  }
  if (
    rateLimitRemainingRequests !== null &&
    rateLimitLimitRequests !== null
  ) {
    parts.push(
      `${rateLimitRemainingRequests.toLocaleString()}/${rateLimitLimitRequests.toLocaleString()} req/min left`,
    );
  }
  if (rateLimitRemainingTokens !== null && rateLimitLimitTokens !== null) {
    parts.push(
      `${Math.round(rateLimitRemainingTokens / 1_000).toLocaleString()}k/${Math.round(rateLimitLimitTokens / 1_000).toLocaleString()}k tok/min left`,
    );
  }

  return {
    billingSource,
    remainingUsd,
    limitUsd,
    usedUsd,
    requestAllowanceUsd,
    rateLimitRemainingRequests,
    rateLimitLimitRequests,
    rateLimitRemainingTokens,
    rateLimitLimitTokens,
    summary: parts.length > 0 ? parts.join(" · ") : null,
    observedAt: new Date().toISOString(),
  };
}

function safeConnectionFailureMessage(
  status: number,
  providerMessage: string,
  code: string | null,
  apiKey: string,
  retryAfterMs: number | null,
  model: string,
): {
  kind: TestAiConnectionResult["kind"];
  message: string;
  actionUrl: string | null;
} {
  const sanitizedProviderMsg = redactSecretText(providerMessage, apiKey);
  const accessFailure = describeAiAccessFailure(
    status,
    sanitizedProviderMsg,
    "person",
    retryAfterMs,
    code,
  );
  // A 404 is reported below as a rejected/retired model or endpoint.
  if (accessFailure && accessFailure.reason !== "route") {
    const safeMsg =
      accessFailure.reason === "authentication" ||
      accessFailure.reason === "permission"
        ? accessFailure.message
        : redactSecretText(
            accessFailure.providerMessage ?? accessFailure.message,
            apiKey,
          );
    return {
      kind: accessFailure.reason,
      message: safeMsg,
      actionUrl: accessFailure.actionUrl,
    };
  }
  if (status === 429) {
    return {
      kind: "rate_limited",
      message:
        sanitizedProviderMsg ||
        "The provider rate-limited this test request (HTTP 429).",
      actionUrl: null,
    };
  }
  if (status === 404) {
    const detail = sanitizedProviderMsg
      ? `${sanitizedProviderMsg} — `
      : `Model "${model}" was not found on this endpoint (HTTP 404) — `;
    return {
      kind: "invalid_request",
      message: `${detail}this model or promo route may have ended. Use the quick-switch buttons below to move to paid muse-ember-1.1 (Meta Model API) or deepseek-v4.1-flash (OpenCode Zen, OpenCode Go, or OpenRouter).`,
      actionUrl: null,
    };
  }
  if (status === 400) {
    return {
      kind: "invalid_request",
      message:
        sanitizedProviderMsg ||
        `Provider rejected the model or endpoint (HTTP ${status}).`,
      actionUrl: null,
    };
  }
  return {
    kind: "error",
    message: sanitizedProviderMsg || `Provider returned HTTP ${status}.`,
    actionUrl: null,
  };
}

function parseRetryAfterHeaderMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1_000);
  }
  const timestamp = Date.parse(header);
  return Number.isFinite(timestamp)
    ? Math.max(0, timestamp - Date.now())
    : null;
}

/**
 * Verifies auth, credits/quota, and model access with a minimal 1-turn probe.
 * Never logs or returns API keys.
 */
export async function testAiProviderConnection(input: {
  apiKey: string | null | undefined;
  baseUrl: string;
  apiMode: AiApiMode;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<TestAiConnectionResult> {
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  const model = input.model.trim();
  const baseUrl = input.baseUrl.trim();
  let providerOrigin = baseUrl || "unknown";
  try {
    providerOrigin = new URL(baseUrl).origin;
  } catch {
    return {
      ok: false,
      kind: "invalid_request",
      provider: providerOrigin,
      model: model || "unknown",
      latencyMs: elapsed(),
      message: "Enter a valid http or https base URL.",
      actionUrl: null,
    };
  }
  if (!model) {
    return {
      ok: false,
      kind: "invalid_request",
      provider: providerOrigin,
      model: "unknown",
      latencyMs: elapsed(),
      message: "Enter a model name before testing the connection.",
      actionUrl: null,
    };
  }
  const apiKey = input.apiKey?.trim();
  if (!apiKey) {
    return {
      ok: false,
      kind: "missing_key",
      provider: providerOrigin,
      model,
      latencyMs: elapsed(),
      message:
        "No API key is configured for this provider. Add a key or configure .env.local.",
      actionUrl: null,
    };
  }

  const url = buildModelUrl(baseUrl, input.apiMode);
  const headers: Record<string, string> =
    input.apiMode === "messages"
      ? {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
          "User-Agent": JOB_FINDER_MODEL_CLIENT_USER_AGENT,
        }
      : buildModelRequestHeaders({
          apiKey,
          baseUrl,
          conversationKey: "settings-connection-check",
        });

  const body =
    input.apiMode === "messages"
      ? {
          model,
          max_tokens: 16,
          messages: [{ role: "user", content: "Reply with ok." }],
        }
      : input.apiMode === "responses"
        ? {
            model,
            input: [
              {
                role: "user",
                content: [{ type: "input_text", text: "Reply with ok." }],
              },
            ],
            max_output_tokens: 16,
            stream: false,
          }
        : {
            model,
            messages: [{ role: "user", content: "Reply with ok." }],
            max_tokens: 16,
            stream: false,
          };

  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const fetchFn = input.fetchImpl ?? fetch;

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const rawBody = await response.text().catch(() => "");
    if (response.ok) {
      let parsedBody: unknown = null;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return {
          ok: false,
          kind: "invalid_request",
          provider: providerOrigin,
          model,
          latencyMs: elapsed(),
          message:
            "Endpoint did not return a JSON API response. Check the base URL and API protocol.",
          actionUrl: null,
        };
      }
      if (
        parsedBody &&
        typeof parsedBody === "object" &&
        "error" in parsedBody &&
        (parsedBody as { error?: unknown }).error
      ) {
        const { message: embeddedMsg, code: embeddedCode } =
          extractErrorDetails(rawBody);
        const embeddedStatus = isAccountQuotaRefusal(embeddedMsg, embeddedCode)
          ? 402
          : 400;
        const failure = safeConnectionFailureMessage(
          embeddedStatus,
          embeddedMsg,
          embeddedCode,
          apiKey,
          parseAdvisedRetryAfterMs(embeddedMsg),
          model,
        );
        return {
          ok: false,
          kind: failure.kind,
          provider: providerOrigin,
          model,
          latencyMs: elapsed(),
          message: failure.message,
          actionUrl: failure.actionUrl,
          httpStatus: embeddedStatus,
          providerQuota: null,
        };
      }
      if (!hasValidProtocolCompletion(parsedBody, input.apiMode)) {
        return {
          ok: false,
          kind: "invalid_request",
          provider: providerOrigin,
          model,
          latencyMs: elapsed(),
          message:
            "Endpoint responded 200 OK, but the response did not match the selected API protocol.",
          actionUrl: null,
          httpStatus: response.status,
          providerQuota: null,
        };
      }
      const providerQuota = extractProviderQuotaSnapshot(
        parsedBody,
        response.headers,
      );
      return {
        ok: true,
        kind: "ok",
        provider: providerOrigin,
        model,
        latencyMs: elapsed(),
        message: providerQuota?.summary
          ? `Connected to ${model} (${elapsed()} ms). ${providerQuota.summary}.`
          : `Connected to ${model} (${elapsed()} ms).`,
        actionUrl: null,
        httpStatus: response.status,
        providerQuota,
      };
    }
    const { message: providerMessage, code } = extractErrorDetails(rawBody);
    const retryAfterMs =
      parseRetryAfterHeaderMs(response.headers.get("retry-after")) ??
      parseAdvisedRetryAfterMs(providerMessage);
    const failure = safeConnectionFailureMessage(
      response.status,
      providerMessage,
      code,
      apiKey,
      retryAfterMs,
      model,
    );
    return {
      ok: false,
      kind: failure.kind,
      provider: providerOrigin,
      model,
      latencyMs: elapsed(),
      message: failure.message,
      actionUrl: failure.actionUrl,
      httpStatus: response.status,
      providerQuota: null,
    };
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || controller.signal.aborted);
    return {
      ok: false,
      kind: "network",
      provider: providerOrigin,
      model,
      latencyMs: elapsed(),
      message: aborted
        ? `Connection check timed out after ${Math.round(timeoutMs / 1_000)}s.`
        : error instanceof Error
          ? redactSecretText(error.message, apiKey) ||
            "Could not reach the AI provider."
          : "Could not reach the AI provider.",
      actionUrl: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
