/**
 * Effective send-ledger resolution (#656 parity with packages/db/src/job-store/sends/sent-postings.ts)
 * and cross-job posting-page duplicate detection.
 */

function trimmedNonEmpty(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function latestOutcomeTimestampMs(entry) {
  let maxMs = Number.NaN;
  const consider = (raw) => {
    if (!raw) return;
    const parsed = Date.parse(raw);
    if (
      Number.isFinite(parsed) &&
      (!Number.isFinite(maxMs) || parsed > maxMs)
    ) {
      maxMs = parsed;
    }
  };
  consider(entry.attemptedAt);
  consider(entry.verifiedAt);
  for (const item of entry.evidence ?? []) consider(item?.observedAt);
  return maxMs;
}

/**
 * Exact mirror of packages/db/src/job-store/sends/sent-postings.ts selectEffectiveSendOutcomes.
 * Resolves send_keys pointers per idempotencyKey/preflightId and falls back to the single
 * latest outcome per (jobId, key) so superseded rows are never counted as duplicates.
 */
export function selectEffectiveSendOutcomes(outcomes, keys) {
  const keysByIdem = new Map();
  const keysByPf = new Map();
  for (const key of keys) {
    const idem = trimmedNonEmpty(key.idempotencyKey);
    if (idem && !keysByIdem.has(idem)) keysByIdem.set(idem, key);
    const pf = trimmedNonEmpty(key.preflightId);
    if (pf && !keysByPf.has(pf)) keysByPf.set(pf, key);
  }

  const validOutcomes = [];
  const byId = new Map();
  for (const [index, entry] of outcomes.entries()) {
    const outcome = trimmedNonEmpty(entry.outcome);
    if (!outcome) continue;
    const indexed = {
      entry,
      index,
      outcome,
      idem: trimmedNonEmpty(entry.idempotencyKey),
      pf: trimmedNonEmpty(entry.preflightId),
    };
    validOutcomes.push(indexed);
    if (!byId.has(entry.id)) byId.set(entry.id, indexed);
  }

  const kept = [];
  const fallbackGroups = new Map();

  for (const indexed of validOutcomes) {
    const idemKey = indexed.idem ? keysByIdem.get(indexed.idem) : undefined;
    const matchedKey =
      idemKey ?? (indexed.pf ? keysByPf.get(indexed.pf) : undefined);
    const matchedBy = idemKey ? "idem" : matchedKey ? "pf" : null;

    const pointerOutcomeId = trimmedNonEmpty(matchedKey?.outcomeId);
    const pointerOutcome = trimmedNonEmpty(matchedKey?.outcome);
    const target = pointerOutcomeId ? byId.get(pointerOutcomeId) : undefined;
    const pointerOwnerMatches =
      target !== undefined &&
      matchedKey !== undefined &&
      target.entry.jobId === indexed.entry.jobId &&
      target.outcome === pointerOutcome &&
      ((matchedBy === "idem" &&
        target.idem !== null &&
        target.idem === trimmedNonEmpty(matchedKey.idempotencyKey)) ||
        (matchedBy === "pf" &&
          target.pf !== null &&
          target.pf === trimmedNonEmpty(matchedKey.preflightId)));

    if (pointerOwnerMatches) {
      if (
        indexed.entry.id === pointerOutcomeId &&
        indexed.outcome === pointerOutcome
      ) {
        kept.push(indexed);
      }
      continue;
    }

    const fallbackKey = indexed.idem
      ? `idem:${indexed.idem}`
      : indexed.pf
        ? `pf:${indexed.pf}`
        : `id:${indexed.entry.id}`;
    const groupId = `${indexed.entry.jobId}\0${fallbackKey}`;
    const group = fallbackGroups.get(groupId);
    if (group) group.push(indexed);
    else fallbackGroups.set(groupId, [indexed]);
  }

  for (const group of fallbackGroups.values()) {
    let best = group[0];
    let bestMs = latestOutcomeTimestampMs(best.entry);
    for (let i = 1; i < group.length; i += 1) {
      const candidate = group[i];
      const candidateMs = latestOutcomeTimestampMs(candidate.entry);
      const bestHasTs = Number.isFinite(bestMs);
      const candidateHasTs = Number.isFinite(candidateMs);
      let candidateWins = false;
      if (candidateHasTs && !bestHasTs) {
        candidateWins = true;
      } else if (candidateHasTs && bestHasTs && candidateMs !== bestMs) {
        candidateWins = candidateMs > bestMs;
      } else if (
        candidate.entry.rowOrder !== undefined &&
        best.entry.rowOrder !== undefined
      ) {
        candidateWins = candidate.entry.rowOrder > best.entry.rowOrder;
      } else {
        candidateWins = candidate.index > best.index;
      }
      if (candidateWins) {
        best = candidate;
        bestMs = candidateMs;
      }
    }
    kept.push(best);
  }

  kept.sort((a, b) => a.index - b.index);
  return kept.map(({ entry }) => entry.item);
}

const MAILBOX_HOSTS = new Set([
  "mail.google.com",
  "gmail.com",
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "mail.yahoo.com",
]);

const NON_POSTING_PATH_RE =
  /\/(?:oops|404(?:\.html)?|not[-_]found|page-not-found|job-not-found|blog|log[-_]?in|sign[-_]?in|sign[-_]?up|log[-_]?out|oauth|register|auth\/register|account\/(?:login|signin|signup|register)|sessions?\/new)(?:\/|$)/i;

/**
 * Shared tenant-wide confirmation, candidate portal, applied-jobs list, and home paths
 * that are NOT vacancy-specific posting pages (e.g. Workday /userhome, /jobtasks/completed,
 * Wellfound /jobs/applications).
 */
const SHARED_NON_VACANCY_PATH_RE =
  /\/(?:userhome|jobtasks\/completed|(?:jobs|candidate|applicant|account|profile|dashboard|my)\/applications|jobs\/applied|my[-_]applications|applied[-_]jobs|thank-you|thankyou|confirmation|success)(?:\/|$)/i;

function isMailboxHost(host) {
  for (const mailbox of MAILBOX_HOSTS) {
    if (host === mailbox || host.endsWith(`.${mailbox}`)) return true;
  }
  return false;
}

export function isNonPostingUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return true;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return true;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.toLowerCase();
    if (isMailboxHost(host)) return true;
    if (NON_POSTING_PATH_RE.test(pathname)) return true;
    if (SHARED_NON_VACANCY_PATH_RE.test(pathname)) return true;
    if (
      /^(?:accounts?|auth|login|signin|sso)\./.test(host) &&
      (pathname === "/" ||
        /continue|redirect|return_to|next=/.test(parsed.search))
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function normalizePostingPage(rawUrl) {
  if (isNonPostingUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
    if (segments.length < 2) return null;
    // Workday tenant-wide paths without a vacancy-specific /job/ or /details/ segment are not posting-specific
    if (
      (host.includes("myworkdayjobs.com") ||
        host.includes("myworkdaysite.com")) &&
      !segments.includes("job") &&
      !segments.includes("details")
    ) {
      return null;
    }
    return `${host}/${segments.join("/")}`;
  } catch {
    return null;
  }
}

/**
 * Extract normalized posting pages from outcome, execution, and review records,
 * matching packages/db/src/job-store/sends/sent-postings.ts recordPages().
 */
export function extractRecordPages({ outcome, execution, review }) {
  const raw = [];
  for (const entry of outcome?.evidence ?? []) {
    if (entry?.destination?.origin && entry?.destination?.safePath) {
      raw.push(`${entry.destination.origin}${entry.destination.safePath}`);
    }
  }
  for (const receipt of execution?.stepReceipts ?? []) {
    if (receipt?.kind === "final" && receipt?.url) raw.push(receipt.url);
  }
  if (review?.pageUrl) raw.push(review.pageUrl);
  const pages = new Set();
  for (const url of raw) {
    const normalized = normalizePostingPage(url);
    if (normalized) pages.add(normalized);
  }
  return [...pages];
}

function splitNormalized(norm) {
  const slash = norm.indexOf("/");
  if (slash === -1) return { host: norm, segments: [] };
  return {
    host: norm.slice(0, slash),
    segments: norm
      .slice(slash + 1)
      .split("/")
      .filter(Boolean),
  };
}

/** True when two posting pages identify the same posting (exact or atOrUnder on >= 2 segments). */
export function postingPagesMatch(pageA, pageB) {
  if (pageA === pageB) return true;
  const a = splitNormalized(pageA);
  const b = splitNormalized(pageB);
  if (a.host !== b.host || a.segments.length < 2 || b.segments.length < 2) {
    return false;
  }
  const shorter =
    a.segments.length <= b.segments.length ? a.segments : b.segments;
  const longer =
    a.segments.length <= b.segments.length ? b.segments : a.segments;
  return shorter.every((seg, idx) => longer[idx] === seg);
}
