import { withApplicationSnapshot } from "../records/application-detail-journal";
import type { Statements } from "../../shared/statements";
import type { JobStore } from "../../shared/store";
import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { compactOutcomeSummaries } from "./posting-outcome-evidence";
import type {
  PriorPostingSendMatch,
  IndexedAppEntry,
  IndexedLedgerEntry,
  IndexedTrackerEntry,
  SameUrlSendLedgerIndex,
} from "./posting-ledger-types";
import {
  prepareApplicationEntries,
  prepareLedgerEntries,
  readTrackerRows,
  readJobSightings,
} from "./posting-ledger-inputs";
import {
  indexApplicationEntries,
  indexLedgerEntries,
  indexTrackerEntries,
} from "./posting-ledger-index-entries";
import {
  urlFactCaches,
  urlFactsFor,
  sameUrlSendLedgerRevision,
} from "./posting-ledger-cache";

const sameUrlSendLedgerCaches = new WeakMap<
  Statements,
  SameUrlSendLedgerIndex
>();

export function releaseSameUrlSendLedgerCache(sql: Statements): void {
  sameUrlSendLedgerCaches.delete(sql);
  urlFactCaches.delete(sql);
}

function collectOrderedMatches<T extends { order: number }>(
  index: ReadonlyMap<string, readonly T[]>,
  targetKeys: ReadonlySet<string>,
): T[] {
  if (targetKeys.size === 1) {
    const [onlyKey] = targetKeys;
    const hit = onlyKey ? index.get(onlyKey) : undefined;
    return hit ? [...hit] : [];
  }
  const seen = new Set<T>();
  const matches: T[] = [];
  for (const key of targetKeys) {
    const hit = index.get(key);
    if (!hit) continue;
    for (const entry of hit) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      matches.push(entry);
    }
  }
  if (matches.length > 1) {
    matches.sort((a, b) => a.order - b.order);
  }
  return matches;
}

function buildSameUrlSendLedgerIndex(
  store: JobStore,
  revision: string,
): SameUrlSendLedgerIndex {
  const urlFacts = urlFactsFor(store.sql);
  const safePostingUrl = (url: string): string | undefined =>
    urlFacts(url).safe ?? undefined;
  const safeApplyPostingUrl = (url: string | null): string | null =>
    url ? urlFacts(url).safe : null;

  const appEntriesByUrl = new Map<string, IndexedAppEntry[]>();
  const ledgerEntriesByUrl = new Map<string, IndexedLedgerEntry[]>();
  const trackerEntriesByUrl = new Map<string, IndexedTrackerEntry[]>();
  const settledIdempotencyCounts = new Map<string, number>();
  const settledPreflightCounts = new Map<string, number>();
  const appRowSettledById = new Map<
    number,
    { kind: "idem" | "pf"; key: string }
  >();

  const relevantJobIds = new Set<number>();
  const state = {
    relevantJobIds,
    settledIdempotencyCounts,
    settledPreflightCounts,
    appRowSettledById,
  };
  const preparedApps = prepareApplicationEntries(store, state);
  const ledger = prepareLedgerEntries(store, state);
  const trackerRows = readTrackerRows(store);
  for (const row of trackerRows) relevantJobIds.add(row.job_id);

  const sightingsByJobId = readJobSightings(store, relevantJobIds);
  const inputs = {
    urlFacts,
    safePostingUrl,
    safeApplyPostingUrl,
    sightingsByJobId,
  };
  indexApplicationEntries(inputs, preparedApps, appEntriesByUrl);
  indexLedgerEntries(store, inputs, ledger, ledgerEntriesByUrl);
  indexTrackerEntries(inputs, trackerRows, trackerEntriesByUrl);
  return {
    revision,
    appEntriesByUrl,
    ledgerEntriesByUrl,
    trackerEntriesByUrl,
    settledIdempotencyCounts,
    settledPreflightCounts,
    appRowSettledById,
  };
}

function loadSameUrlSendLedgerIndex(store: JobStore): SameUrlSendLedgerIndex {
  const revision = sameUrlSendLedgerRevision(store);
  const existing = sameUrlSendLedgerCaches.get(store.sql);
  if (existing && existing.revision === revision) return existing;
  const built = withApplicationSnapshot(
    store.sql,
    () => buildSameUrlSendLedgerIndex(store, revision ?? ""),
    store.db,
  );
  if (revision !== undefined) sameUrlSendLedgerCaches.set(store.sql, built);
  return built;
}

/**
 * Finds prior confirmed submissions or unresolved uncertain sends across
 * `applications`, effective `send_outcomes` ledger rows, and `tracker` whose
 * posting URL, specific apply URL, sighting URL, or recorded form URL matches
 * any specific URL of the candidate posting. Supplies complete send-ledger
 * facts to pre-resume vetting even when company names vary across boards.
 */
export function querySameUrlSendLedgerMatches(
  store: JobStore,
  input: {
    urls: readonly (string | null | undefined)[];
    excludeApplicationId?: number;
  },
  compactText: (value: string) => string,
): PriorPostingSendMatch[] {
  const targetKeys = new Set<string>();
  for (const raw of input.urls) {
    const trimmed = raw?.trim();
    if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
    targetKeys.add(normalizeUrl(trimmed));
  }
  if (targetKeys.size === 0) return [];

  const index = loadSameUrlSendLedgerIndex(store);
  const results: PriorPostingSendMatch[] = [];
  const seenKey = new Set<string>();
  const sentJobIds = new Set<number>();

  for (const entry of collectOrderedMatches(
    index.appEntriesByUrl,
    targetKeys,
  )) {
    if (
      input.excludeApplicationId !== undefined &&
      entry.applicationId === input.excludeApplicationId
    ) {
      continue;
    }
    const dedup = `app:${entry.applicationId}:${entry.state}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (entry.state === "submitted") sentJobIds.add(entry.jobId);
    const evidence = compactOutcomeSummaries(
      entry.rawEvidenceSummaries,
      entry.rawBrowserActionDetail,
      compactText,
    );
    results.push({
      applicationId: entry.applicationId,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: entry.state,
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      ...(entry.recordedUrls ? { recordedUrls: [...entry.recordedUrls] } : {}),
      submittedAt: entry.submittedAt,
      ...(evidence.length ? { evidence } : {}),
    });
  }

  const excludedSettled =
    input.excludeApplicationId !== undefined
      ? index.appRowSettledById.get(input.excludeApplicationId)
      : undefined;

  for (const entry of collectOrderedMatches(
    index.ledgerEntriesByUrl,
    targetKeys,
  )) {
    if (entry.state === "uncertain") {
      if (entry.idempotencyKey) {
        const count =
          index.settledIdempotencyCounts.get(entry.idempotencyKey) ?? 0;
        const excludedCount =
          excludedSettled?.kind === "idem" &&
          excludedSettled.key === entry.idempotencyKey
            ? 1
            : 0;
        if (count > excludedCount) continue;
      } else if (entry.preflightId) {
        const count = index.settledPreflightCounts.get(entry.preflightId) ?? 0;
        const excludedCount =
          excludedSettled?.kind === "pf" &&
          excludedSettled.key === entry.preflightId
            ? 1
            : 0;
        if (count > excludedCount) continue;
      }
    }
    if (entry.state === "submitted" && sentJobIds.has(entry.jobId)) continue;
    const dedup = `ledger:${entry.jobId}:${entry.state}:${entry.idempotencyKey ?? entry.preflightId ?? ""}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    if (entry.state === "submitted") sentJobIds.add(entry.jobId);
    const evidence = compactOutcomeSummaries(
      entry.rawEvidenceSummaries,
      entry.rawBrowserActionDetail,
      compactText,
    );
    results.push({
      applicationId: null,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: entry.state,
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      ...(entry.recordedUrls ? { recordedUrls: [...entry.recordedUrls] } : {}),
      submittedAt: entry.submittedAt,
      ...(evidence.length ? { evidence } : {}),
    });
  }

  for (const entry of collectOrderedMatches(
    index.trackerEntriesByUrl,
    targetKeys,
  )) {
    if (sentJobIds.has(entry.jobId)) continue;
    sentJobIds.add(entry.jobId);
    results.push({
      applicationId: null,
      jobId: entry.jobId,
      company: entry.company,
      title: entry.title,
      state: "submitted",
      ...(entry.url ? { url: entry.url } : {}),
      applyUrl: entry.applyUrl,
      submittedAt: entry.submittedAt,
    });
  }

  return results;
}
