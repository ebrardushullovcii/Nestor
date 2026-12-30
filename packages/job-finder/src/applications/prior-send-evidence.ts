import { compactResponseText } from "@nestor/browser-agent";
import type { CandidateApplicationHistory } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";

const MAX_PRIOR_SEND_EVIDENCE_CHARS = 300;

export function compactPriorSendEvidence(value: string): string {
  const safe = compactResponseText(value) ?? value;
  const collapsed = safe.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_PRIOR_SEND_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_PRIOR_SEND_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

function isSpecificPriorSendUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed) return false;
  return (
    parsed.search.length > 1 ||
    parsed.pathname.split("/").filter(Boolean).length >= 2
  );
}

function isApiPathUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed) return false;
  const lower = parsed.pathname.toLowerCase();
  return lower.startsWith("/api/") || lower.includes("/api/v");
}

export function pickAuthoritativePostingUrl(
  app: CandidateApplicationHistory["applications"][number],
  evidence: readonly { destination: { origin: string; safePath: string } }[],
  origin: string,
): string | undefined {
  const outcomeUrls = [...evidence]
    .reverse()
    .map((item) =>
      sanitizeRecordedUrl(
        `${item.destination.origin}${item.destination.safePath}`,
      ),
    )
    .filter((url): url is string =>
      Boolean(url && isSpecificPriorSendUrl(url)),
    );
  const outcomeMatch =
    outcomeUrls.find(
      (url) => URL.parse(url)?.origin === origin && !isApiPathUrl(url),
    ) ??
    outcomeUrls.find((url) => !isApiPathUrl(url)) ??
    outcomeUrls[0];
  if (outcomeMatch) return outcomeMatch;

  const safeApplyUrl = sanitizeRecordedUrl(app.applyUrl);
  if (safeApplyUrl && isSpecificPriorSendUrl(safeApplyUrl)) {
    return safeApplyUrl;
  }

  const recordedUrls = (app.recordedUrls ?? [])
    .map((url) => sanitizeRecordedUrl(url))
    .filter((url): url is string => Boolean(url));
  const recordedMatch =
    recordedUrls.find(
      (url) =>
        URL.parse(url)?.origin === origin &&
        isSpecificPriorSendUrl(url) &&
        !isApiPathUrl(url),
    ) ??
    recordedUrls.find(
      (url) => isSpecificPriorSendUrl(url) && !isApiPathUrl(url),
    ) ??
    recordedUrls[0];
  if (recordedMatch) return recordedMatch;

  return safeApplyUrl ?? sanitizeRecordedUrl(app.url) ?? undefined;
}
