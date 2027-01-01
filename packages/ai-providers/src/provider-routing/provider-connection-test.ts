import type { AiApiMode, TestAiConnectionResult } from "@nestor/contracts";
import {
  isAccountQuotaRefusal,
  parseAdvisedRetryAfterMs,
} from "./ai-provider-access-state";
import {
  buildModelRequestHeaders,
  JOB_FINDER_MODEL_CLIENT_USER_AGENT,
} from "../model-requests/model-request-identity";
import { buildModelUrl } from "../transport/model-route-options";
import {
  extractErrorDetails,
  redactSecretText,
  safeConnectionFailureMessage,
  parseRetryAfterHeaderMs,
} from "./provider-connection-errors";
import { extractProviderQuotaSnapshot } from "./provider-quota-snapshot";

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
