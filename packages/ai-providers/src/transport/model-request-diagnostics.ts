import { traceEvent } from "@nestor/core/run-trace";
import { isRecord } from "./model-request-errors";
const SAFE_DIAGNOSTIC_ERROR_CODE_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;

const SECRET_LIKE_CODE_PREFIX_RE =
  /^(?:sk|rk|pk|ak|ghp|gho|glpat|xox[baprs])-|^(?:eyJ|bearer)/iu;

export function sanitizeDiagnosticErrorCode(
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (
    !SAFE_DIAGNOSTIC_ERROR_CODE_RE.test(trimmed) ||
    SECRET_LIKE_CODE_PREFIX_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function sanitizeDiagnosticSnippet(
  text: string,
  maxLength = 200,
): string {
  const scrubbed = text
    .replace(
      /\b(cookie|set-cookie)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\r\n"')]+)/giu,
      "$1$2[redacted]",
    )
    .replace(
      /\b(authorization)\s*([:=])\s*(?:[A-Za-z0-9_-]+\s+)?(?:"[^"]*"|'[^']*'|[^\s,;'"]+)/giu,
      "$1$2[redacted]",
    )
    .replace(
      /\b(x-api-key|api[-_]?key|access[-_]?token|auth[-_]?token|secret|password|passwd|session[-_]?id)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;'"]+)/giu,
      "$1$2[redacted]",
    )
    .replace(/\b(?:Bearer|Basic)\s+\S+/giu, "Bearer [redacted]")
    .replace(
      /\b(?:sk|rk|pk|ak|ghp|gho|glpat|xox[baprs])-[A-Za-z0-9_-]{8,}\b/gu,
      "[redacted-key]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
      "[redacted-jwt]",
    )
    .replace(/(https?:\/\/[^\s<>"'`?]+)\?[^\s<>"'`]+/giu, "$1?[redacted-query]")
    .replace(/\s+/gu, " ")
    .trim();
  return scrubbed.length > maxLength
    ? `${scrubbed.slice(0, maxLength - 1)}…`
    : scrubbed;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function observeModelTraceResponse(traceId: string | null) {
  let reportedSignature = "";
  return (payload: unknown) => {
    if (traceId && isRecord(payload)) {
      const signature = JSON.stringify({
        model: payload.model,
        effort: payload.reasoning_effort ?? payload.reasoning,
      });
      if (
        (payload.model || payload.reasoning_effort || payload.reasoning) &&
        signature !== reportedSignature
      ) {
        reportedSignature = signature;
        traceEvent("provider_reported", {
          id: traceId,
          model: payload.model ?? null,
          effort:
            payload.reasoning_effort ??
            (isRecord(payload.reasoning) ? payload.reasoning.effort : null) ??
            null,
        });
      }
      const choice: unknown = Array.isArray(payload.choices)
        ? payload.choices[0]
        : null;
      if (
        (isRecord(choice) && choice.message) ||
        payload.output ||
        payload.output_text
      )
        traceEvent("provider_response_raw", {
          id: traceId,
          response: payload,
        });
    }
  };
}
