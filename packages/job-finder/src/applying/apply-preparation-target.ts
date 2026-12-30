import type { ApplyPreparationInput } from "./apply-preparation-authority";

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export function resolveApplicationPreparationTarget(input: {
  executionInput: ApplyPreparationInput;
  currentUrl?: string;
}): { targetUrl: string; isContinuation: boolean } {
  const configuredUrl =
    input.executionInput.job.applicationUrl ??
    input.executionInput.job.canonicalUrl;
  const isContinuation =
    !input.executionInput.reopenFromAddress &&
    Boolean(input.executionInput.startingUrl?.trim());
  const permittedOrigins = new Set(
    [
      originOf(configuredUrl),
      ...(input.executionInput.applyAllowedOrigins ?? []).map(originOf),
    ].filter((origin): origin is string => origin !== null),
  );
  const currentUrl = input.currentUrl?.trim() ?? "";
  const currentOrigin = originOf(currentUrl);

  // The browser runtime owns the exact Page binding. Its live URL, observed
  // after an authorized sign-in or other setup, is newer than the persisted
  // checkpoint and listing URLs. Only trust it inside this application's
  // already-authorized origins.
  if (currentOrigin && permittedOrigins.has(currentOrigin)) {
    return { targetUrl: currentUrl, isContinuation };
  }

  const persistedStart = input.executionInput.startingUrl?.trim();
  return {
    targetUrl:
      persistedStart && originOf(persistedStart)
        ? persistedStart
        : configuredUrl,
    isContinuation,
  };
}
