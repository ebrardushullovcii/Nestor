import { normalizeFactText } from "./profile-edit-review";

export function detectRequestedWorkMode(
  request: string,
): "remote" | "hybrid" | "onsite" | null {
  const normalized = request.toLowerCase();

  if (/\bremote\b/.test(normalized)) {
    return "remote";
  }

  if (/\bhybrid\b/.test(normalized)) {
    return "hybrid";
  }

  if (/\bonsite\b|on-site|in office|in-office/.test(normalized)) {
    return "onsite";
  }

  return null;
}

export function detectRequestedVisaSponsorship(
  request: string,
): boolean | null {
  const normalized = normalizeFactText(request);

  if (!/\b(visa|sponsorship|sponsor)\b/.test(normalized)) {
    return null;
  }

  const negativePatterns = [
    /\b(?:do not|don't|dont)\s+need\s+(?:a\s+)?visa\b/,
    /\b(?:do not|don't|dont)\s+need\s+sponsorship\b/,
    /\b(?:do not|don't|dont)\s+want\s+(?:a\s+)?visa\b/,
    /\bno\s+(?:visa|sponsorship)\b/,
    /\bwithout\s+(?:visa\s+)?sponsorship\b/,
    /\bno\s+need\s+for\s+(?:visa\s+)?sponsorship\b/,
  ] as const;
  const positivePatterns = [
    /\bneed\s+(?:a\s+)?visa\b/,
    /\bneed\s+sponsorship\b/,
    /\brequire\s+(?:visa\s+)?sponsorship\b/,
    /\brequires\s+(?:visa\s+)?sponsorship\b/,
    /\bwill\s+need\s+(?:visa\s+)?sponsorship\b/,
  ] as const;

  if (negativePatterns.some((pattern) => pattern.test(normalized))) {
    return false;
  }

  if (positivePatterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  return null;
}

export function detectRequestedRemoteEligibility(
  request: string,
): boolean | null {
  const normalized = normalizeFactText(request);

  if (!/\bremote\b/.test(normalized)) {
    return null;
  }

  const positivePatterns = [
    /\b(?:i am|i'm|im)?\s*(?:fine|okay|ok|happy|able|available)\s+(?:to\s+)?work(?:ing)?\s+remote\b/,
    /\bcan\s+work\s+remote\b/,
    /\bprefer(?:red|ing)?\s+remote\b/,
    /\bremote\s+eligible\b/,
    /\b(?:fully\s+)?remote\s+is\s+fine\b/,
  ] as const;
  const negativePatterns = [
    /\b(?:can(?:not|'t)|cannot|won't|will not|not)\s+work\s+remote\b/,
    /\bnot\s+remote\b/,
  ] as const;

  if (negativePatterns.some((pattern) => pattern.test(normalized))) {
    return false;
  }

  if (positivePatterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  return detectRequestedWorkMode(request) === "remote" ? true : null;
}

export function requestLooksLikeWorkModePreferenceEdit(
  request: string,
): boolean {
  const normalized = normalizeFactText(request);

  if (
    /preferred locations|locations to search|target locations|excluded locations/.test(
      normalized,
    )
  ) {
    return false;
  }

  return /\b(work mode|workstyle|work style|prefer(?:red|ed)?|remote work|hybrid work|onsite work|on site work)\b/.test(
    normalized,
  );
}

export function requestLooksLikeLocationListEdit(request: string): boolean {
  const normalized = normalizeFactText(request);

  return /preferred locations|locations to search|target locations|excluded locations/.test(
    normalized,
  );
}
