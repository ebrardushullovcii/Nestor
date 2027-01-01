import { ModelRequestTimeoutError } from "../transport/model-request-transport";

export function parseConfiguredTimeoutMs(
  value: string | undefined,
): number | undefined {
  const parsedValue = Number.parseInt(value ?? "", 10);

  if (!Number.isFinite(parsedValue) || parsedValue < 1_000) {
    return undefined;
  }

  return parsedValue;
}

export function normalizeTimeoutLikeError(
  error: unknown,
  timeoutMs: number | undefined,
): Error {
  if (timeoutMs === undefined)
    return error instanceof Error ? error : new Error(String(error));
  if (error instanceof ModelRequestTimeoutError) {
    return error;
  }
  const message = error instanceof Error ? error.message.trim() : "";
  const isAbortLikeMessage =
    message === "This operation was aborted" ||
    message === "The operation was aborted" ||
    message === "signal is aborted without reason";

  if (error instanceof DOMException && error.name === "AbortError") {
    return new DOMException(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
      "AbortError",
    );
  }

  if (error instanceof Error && error.name === "AbortError") {
    const abortError = new Error(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
    );
    abortError.name = "AbortError";
    return abortError;
  }

  if (isAbortLikeMessage) {
    const abortError = new Error(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
    );
    abortError.name = "AbortError";
    return abortError;
  }

  return error instanceof Error ? error : new Error(String(error));
}
