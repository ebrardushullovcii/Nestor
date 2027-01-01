import type { TestAiConnectionResult } from "@nestor/contracts";
import { describeAiAccessFailure } from "../ai-provider-access-state";

export function extractErrorDetails(rawBody: string): {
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

export function redactSecretText(raw: string, apiKey: string): string {
  let sanitized = raw;
  if (apiKey.length >= 4) {
    sanitized = sanitized.replaceAll(apiKey, "[redacted]");
  }
  sanitized = sanitized
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/giu, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|ak|pk)-[A-Za-z0-9_-]{8,}\b/gu, "[redacted]");
  return sanitized.trim().slice(0, 300);
}

export function safeConnectionFailureMessage(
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
  // Report model availability separately from account access below.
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
  if (accessFailure?.reason === "route") {
    const detail = sanitizedProviderMsg
      ? `${sanitizedProviderMsg} — `
      : `Model "${model}" is unavailable on this endpoint (HTTP ${status}) — `;
    return {
      kind: "invalid_request",
      message: `${detail}test another available model, such as deepseek-v4.1-flash on OpenCode Go or muse-ember-1.1 on the Meta Model API.`,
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

export function parseRetryAfterHeaderMs(header: string | null): number | null {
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
