import type { KnownJobUrlLookup, JobPosting } from "@nestor/contracts";
import { postingRouteHash } from "./job-identity";
import type { ApplyFormObservation } from "../../page/page-types";

export type KnownPostingStatus =
  | "applied"
  | "shortlisted"
  | "resume"
  | "hidden"
  | "saved";

export interface KnownPostingMatch {
  status: KnownPostingStatus;
  /** True when post-`found` (shortlisted/resume/applied/hidden) or holding an active/terminal application. */
  locked: boolean;
  /** How persisted state matched this posting. */
  matchedBy: "url" | "source_job_id" | "company_title";
  /** False when an unapplied saved row lacks a complete full read and still needs reading. */
  complete?: boolean;
}

export interface KnownPostingQuery {
  url?: string | null | undefined;
  sourceId?: string | null | undefined;
  sourceJobId?: string | null | undefined;
  company?: string | null | undefined;
  title?: string | null | undefined;
  /** Raw visible lines from a listing card for source-scoped normalized (company, title) matching. */
  cardLines?: readonly string[] | undefined;
}

type KnownPostingDetailsLookup = (
  queries: readonly KnownPostingQuery[],
) => Promise<ReadonlyMap<number, KnownPostingMatch>>;

interface KnownJobUrlLookupWithDetails extends KnownJobUrlLookup {
  lookupKnownPostings?: KnownPostingDetailsLookup;
}

export interface KnownPostingViewCounts {
  totalCards: number;
  newCards: number;
  alreadyKnown: number;
  applied: number;
  shortlisted: number;
  resume: number;
  hidden: number;
  saved: number;
  /** Fuzzy `(company, title)` hints that do not prove an exact URL/ID match and never subtract from `newCards`. */
  sameRoleHints?: number;
}

export interface AnnotatedKnownView {
  observation: ApplyFormObservation;
  counts: KnownPostingViewCounts;
  summaryLine: string | null;
  linkStatuses: ReadonlyMap<string, KnownPostingMatch>;
}

const STATUS_PRIORITY: Record<KnownPostingStatus, number> = {
  applied: 5,
  resume: 4,
  shortlisted: 3,
  hidden: 2,
  saved: 1,
};

/** Extract attached structured DB posting-status lookup when supplied by the orchestrator. */
export function extractKnownPostingDetailsLookup(
  lookup?: KnownJobUrlLookup,
): KnownPostingDetailsLookup | undefined {
  if (!lookup || typeof lookup !== "function") return undefined;
  const candidate = lookup as KnownJobUrlLookupWithDetails;
  return typeof candidate.lookupKnownPostings === "function"
    ? candidate.lookupKnownPostings
    : undefined;
}

/** Preserve listing parameters, path case and hash routes. */
export function postingUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    parsed.hash = postingRouteHash(parsed);
    for (const name of [...parsed.searchParams.keys()])
      if (name.toLowerCase().startsWith("utm_"))
        parsed.searchParams.delete(name);
    parsed.searchParams.sort();
    return parsed.href;
  } catch {
    return url;
  }
}

export async function onlyNewJobs<T extends { canonicalUrl: string }>(
  jobs: readonly T[],
  lookup?: KnownJobUrlLookup,
): Promise<T[]> {
  if (!lookup || !jobs.length) return [...jobs];
  const known = new Set(
    (await lookup(jobs.map((job) => job.canonicalUrl))).map(postingUrlKey),
  );
  return jobs.filter((job) => !known.has(postingUrlKey(job.canonicalUrl)));
}

export function strongerMatch(
  left: KnownPostingMatch | undefined,
  right: KnownPostingMatch | undefined,
): KnownPostingMatch | undefined {
  if (!left) return right;
  if (!right) return left;
  if (STATUS_PRIORITY[right.status] > STATUS_PRIORITY[left.status]) {
    return right;
  }
  if (
    STATUS_PRIORITY[right.status] === STATUS_PRIORITY[left.status] &&
    left.matchedBy === "company_title" &&
    right.matchedBy !== "company_title"
  ) {
    return right;
  }
  return left;
}

export function formatKnownStatusLabel(match: KnownPostingMatch): string {
  const base =
    match.status === "applied"
      ? "already applied"
      : match.status === "shortlisted" || match.status === "resume"
        ? "already shortlisted"
        : match.status === "hidden"
          ? "already hidden"
          : match.complete === false
            ? "already saved — incomplete"
            : "already saved";
  return match.matchedBy === "company_title" ? `${base} — same role` : base;
}

export function formatKnownStatusBadge(match: KnownPostingMatch): string {
  return `[${formatKnownStatusLabel(match)}]`;
}

export function emptyKnownViewCounts(): KnownPostingViewCounts {
  return {
    totalCards: 0,
    newCards: 0,
    alreadyKnown: 0,
    applied: 0,
    shortlisted: 0,
    resume: 0,
    hidden: 0,
    saved: 0,
    sameRoleHints: 0,
  };
}

export function recordKnownMatchInCounts(
  counts: KnownPostingViewCounts,
  match: KnownPostingMatch,
): void {
  // Fuzzy `(company, title)` hints must not inflate exact `alreadyKnown` counts
  // or reduce `newCards`: distinct openings can share a company and title.
  if (match.matchedBy === "company_title") {
    counts.sameRoleHints = (counts.sameRoleHints ?? 0) + 1;
    return;
  }
  counts.alreadyKnown += 1;
  switch (match.status) {
    case "applied":
      counts.applied += 1;
      break;
    case "shortlisted":
      counts.shortlisted += 1;
      break;
    case "resume":
      counts.resume += 1;
      break;
    case "hidden":
      counts.hidden += 1;
      break;
    case "saved":
      counts.saved += 1;
      break;
  }
}

export function formatKnownStatusBreakdown(
  counts: Pick<
    KnownPostingViewCounts,
    "applied" | "shortlisted" | "resume" | "hidden" | "saved"
  >,
): string {
  const parts: string[] = [];
  if (counts.applied > 0) parts.push(`${counts.applied} already applied`);
  const shortlistedTotal = counts.shortlisted + counts.resume;
  if (shortlistedTotal > 0)
    parts.push(`${shortlistedTotal} already shortlisted`);
  if (counts.saved > 0) parts.push(`${counts.saved} already saved`);
  if (counts.hidden > 0) parts.push(`${counts.hidden} already hidden`);
  return parts.join(", ");
}

export function formatKnownPostingCoverageSummary(
  counts: KnownPostingViewCounts,
): string | null {
  const hints = counts.sameRoleHints ?? 0;
  if (counts.alreadyKnown <= 0 && hints <= 0) return null;
  const breakdown = formatKnownStatusBreakdown(counts);
  const detail = breakdown ? ` (${breakdown})` : "";
  const hintSuffix =
    hints > 0
      ? `; ${hints} possible same-role match${hints === 1 ? "" : "es"}`
      : "";
  if (counts.totalCards > 0) {
    return `Known-posting coverage on this view: ${counts.newCards} new, ${counts.alreadyKnown} already known${detail}${hintSuffix}.`;
  }
  return `Known-posting links on this view: ${counts.alreadyKnown} already known${detail}${hintSuffix}.`;
}

/**
 * Resolves known-posting statuses for a batch of queries via the rich DB lookup
 * when supplied, falling back to URL-only `KnownJobUrlLookup` + in-run URLs.
 */
export async function resolveKnownPostingMatches(
  queries: readonly KnownPostingQuery[],
  lookup?: KnownJobUrlLookup,
  inRunKnownKeys?: ReadonlySet<string>,
): Promise<Map<number, KnownPostingMatch>> {
  const results = new Map<number, KnownPostingMatch>();
  if (queries.length === 0) return results;

  const richLookup = extractKnownPostingDetailsLookup(lookup);
  if (richLookup) {
    const matched = await richLookup(queries);
    for (const [index, entry] of matched) {
      results.set(index, entry);
    }
  } else if (lookup) {
    const urlsToCheck: string[] = [];
    const seen = new Set<string>();
    for (const query of queries) {
      const url = query.url?.trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      urlsToCheck.push(url);
    }
    if (urlsToCheck.length > 0) {
      const knownUrlKeys = new Set(
        (await lookup(urlsToCheck)).map(postingUrlKey),
      );
      for (let index = 0; index < queries.length; index += 1) {
        const url = queries[index]?.url?.trim();
        if (url && knownUrlKeys.has(postingUrlKey(url))) {
          results.set(index, {
            status: "saved",
            locked: false,
            matchedBy: "url",
            complete: true,
          });
        }
      }
    }
  }

  if (inRunKnownKeys && inRunKnownKeys.size > 0) {
    for (let index = 0; index < queries.length; index += 1) {
      if (results.has(index)) continue;
      const url = queries[index]?.url?.trim();
      if (url && inRunKnownKeys.has(`url:${postingUrlKey(url)}`)) {
        results.set(index, {
          status: "saved",
          locked: false,
          matchedBy: "url",
          complete: true,
        });
      }
    }
  }

  return results;
}

// Runaway protection only: productive searches routinely need hundreds of turns.
/** How long one search turn may wait for the model before it is asked again. */

export function jobKey(
  job: Pick<JobPosting, "canonicalUrl" | "sourceJobId" | "source">,
): string {
  const url = job.canonicalUrl ? postingUrlKey(job.canonicalUrl) : null;
  return url ? `url:${url}` : `id:${job.source}:${job.sourceJobId}`;
}
