/** Confirmed or unresolved-uncertain prior send matching one of a posting's specific URLs. */
export interface PriorPostingSendMatch {
  applicationId: number | null;
  jobId: number | null;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  url?: string;
  applyUrl: string | null;
  recordedUrls?: readonly string[];
  submittedAt: string | null;
  evidence?: readonly string[];
}

export interface IndexedAppEntry {
  order: number;
  applicationId: number;
  jobId: number;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  url: string | undefined;
  applyUrl: string | null;
  recordedUrls: readonly string[] | undefined;
  submittedAt: string | null;
  rawEvidenceSummaries: readonly string[];
  rawBrowserActionDetail: string | null;
}

export interface IndexedLedgerEntry {
  order: number;
  jobId: number;
  company: string;
  title: string;
  state: "submitted" | "uncertain";
  idempotencyKey: string | null;
  preflightId: string | null;
  url: string | undefined;
  applyUrl: string | null;
  recordedUrls: readonly string[] | undefined;
  submittedAt: string | null;
  rawEvidenceSummaries: readonly string[];
  rawBrowserActionDetail: string | null;
}

export interface IndexedTrackerEntry {
  order: number;
  jobId: number;
  company: string;
  title: string;
  url: string | undefined;
  applyUrl: string | null;
  submittedAt: string | null;
}

export interface SameUrlSendLedgerIndex {
  revision: string;
  appEntriesByUrl: Map<string, IndexedAppEntry[]>;
  ledgerEntriesByUrl: Map<string, IndexedLedgerEntry[]>;
  trackerEntriesByUrl: Map<string, IndexedTrackerEntry[]>;
  settledIdempotencyCounts: Map<string, number>;
  settledPreflightCounts: Map<string, number>;
  appRowSettledById: Map<number, { kind: "idem" | "pf"; key: string }>;
}

/**
 * Each address's match key (null when it names no one posting) and its
 * recorded form. Both depend on the text alone, and the same addresses come
 * back on every rebuild.
 */
export interface UrlFacts {
  key: string | null;
  safe: string | null;
}

export interface SameUrlPreparation {
  relevantJobIds: Set<number>;
  settledIdempotencyCounts: Map<string, number>;
  settledPreflightCounts: Map<string, number>;
  appRowSettledById: Map<number, { kind: "idem" | "pf"; key: string }>;
}

export interface SameUrlIndexInputs {
  urlFacts: (raw: string) => UrlFacts;
  safePostingUrl: (url: string) => string | undefined;
  safeApplyPostingUrl: (url: string | null) => string | null;
  sightingsByJobId: Map<number, string[]>;
}
