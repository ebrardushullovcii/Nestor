import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { normalizeUrl } from "../../postings/urls";
import { mergeRecordedUrls } from "./posting-outcome-evidence";
import type {
  IndexedAppEntry,
  IndexedLedgerEntry,
  IndexedTrackerEntry,
  SameUrlIndexInputs,
  UrlFacts,
} from "./posting-ledger-types";
import type {
  prepareApplicationEntries,
  prepareLedgerEntries,
  readTrackerRows,
} from "./posting-ledger-inputs";

function specificNormalizedUrls(
  urlFacts: (raw: string) => UrlFacts,
  candidates: readonly (string | null | undefined)[],
): string[] {
  const keys = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const { key } = urlFacts(candidate);
    if (key !== null) keys.add(key);
  }
  return [...keys];
}

function addToUrlIndex<T>(
  index: Map<string, T[]>,
  keys: readonly string[],
  entry: T,
): void {
  for (const key of keys) {
    const list = index.get(key);
    if (list) list.push(entry);
    else index.set(key, [entry]);
  }
}

export function indexApplicationEntries(
  inputs: SameUrlIndexInputs,
  preparedApps: ReturnType<typeof prepareApplicationEntries>,
  appEntriesByUrl: Map<string, IndexedAppEntry[]>,
) {
  const { urlFacts, safePostingUrl, safeApplyPostingUrl, sightingsByJobId } =
    inputs;
  let appOrder = 0;
  for (const { row, parsedOutcome, extractedUrls, state } of preparedApps) {
    const urlKeys = specificNormalizedUrls(urlFacts, [
      row.url,
      row.apply_url,
      ...extractedUrls,
      ...(sightingsByJobId.get(row.job_id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const safeUrl = safePostingUrl(row.url);
    const safeApplyUrl = safeApplyPostingUrl(row.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extractedUrls, known);
    const entry: IndexedAppEntry = {
      order: appOrder++,
      applicationId: row.id,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      state,
      url: safeUrl,
      applyUrl: safeApplyUrl,
      recordedUrls,
      submittedAt:
        row.submitted_at !== null
          ? toIso(row.submitted_at)
          : (parsedOutcome?.verifiedAt ?? parsedOutcome?.attemptedAt ?? null),
      rawEvidenceSummaries: parsedOutcome?.rawEvidenceSummaries ?? [],
      rawBrowserActionDetail: parsedOutcome?.rawBrowserActionDetail ?? null,
    };
    addToUrlIndex(appEntriesByUrl, urlKeys, entry);
  }
}

export function indexLedgerEntries(
  store: JobStore,
  inputs: SameUrlIndexInputs,
  ledger: ReturnType<typeof prepareLedgerEntries>,
  ledgerEntriesByUrl: Map<string, IndexedLedgerEntry[]>,
) {
  const { urlFacts, safePostingUrl, safeApplyPostingUrl, sightingsByJobId } =
    inputs;
  const { parsedLedgerEntries, ledgerJobIds } = ledger;
  const ledgerJobsById = new Map<
    number,
    {
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }
  >();
  if (ledgerJobIds.size > 0) {
    const fetched = store
      .sql(
        `SELECT id, company, title, url, apply_url
         FROM jobs
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...ledgerJobIds])) as Array<{
      id: number;
      company: string;
      title: string;
      url: string;
      apply_url: string | null;
    }>;
    for (const job of fetched) ledgerJobsById.set(job.id, job);
  }

  let ledgerOrder = 0;
  for (const { jobId, parsed, extraUrls } of parsedLedgerEntries) {
    const job = ledgerJobsById.get(jobId);
    if (!job) continue;
    const urlKeys = specificNormalizedUrls(urlFacts, [
      job.url,
      job.apply_url,
      ...extraUrls,
      ...(sightingsByJobId.get(job.id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const safeUrl = safePostingUrl(job.url);
    const safeApplyUrl = safeApplyPostingUrl(job.apply_url);
    const known = new Set(
      [safeUrl, safeApplyUrl]
        .filter((value): value is string => Boolean(value))
        .map(normalizeUrl),
    );
    const recordedUrls = mergeRecordedUrls(undefined, extraUrls, known);
    const entry: IndexedLedgerEntry = {
      order: ledgerOrder++,
      jobId: job.id,
      company: job.company,
      title: job.title,
      state: parsed.outcome === "submitted" ? "submitted" : "uncertain",
      idempotencyKey: parsed.idempotencyKey,
      preflightId: parsed.preflightId,
      url: safeUrl,
      applyUrl: safeApplyUrl,
      recordedUrls,
      submittedAt: parsed.verifiedAt ?? parsed.attemptedAt ?? null,
      rawEvidenceSummaries: parsed.rawEvidenceSummaries,
      rawBrowserActionDetail: parsed.rawBrowserActionDetail,
    };
    addToUrlIndex(ledgerEntriesByUrl, urlKeys, entry);
  }
}

export function indexTrackerEntries(
  inputs: SameUrlIndexInputs,
  trackerRows: ReturnType<typeof readTrackerRows>,
  trackerEntriesByUrl: Map<string, IndexedTrackerEntry[]>,
) {
  const { urlFacts, safePostingUrl, safeApplyPostingUrl, sightingsByJobId } =
    inputs;
  let trackerOrder = 0;
  for (const row of trackerRows) {
    const urlKeys = specificNormalizedUrls(urlFacts, [
      row.url,
      row.apply_url,
      ...(sightingsByJobId.get(row.job_id) ?? []),
    ]);
    if (urlKeys.length === 0) continue;
    const entry: IndexedTrackerEntry = {
      order: trackerOrder++,
      jobId: row.job_id,
      company: row.company,
      title: row.title,
      url: safePostingUrl(row.url),
      applyUrl: safeApplyPostingUrl(row.apply_url),
      submittedAt: row.applied_at === null ? null : toIso(row.applied_at),
    };
    addToUrlIndex(trackerEntriesByUrl, urlKeys, entry);
  }
}
