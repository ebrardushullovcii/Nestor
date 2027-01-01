export type MutableFitHistory = {
  priorPostingReads: Array<
    NonNullable<FitCompanyApplicationHistory["priorPostingReads"]>[number]
  >;
  priorSends: Array<{
    company: string;
    title: string;
    url?: string;
    applyUrl: string | null;
    recordedUrls?: string[];
    submittedAt: string | null;
    evidence?: string[];
  }>;
  priorStops: Array<{
    company: string;
    title: string;
    url?: string;
    applyUrl: string | null;
    recordedUrls?: string[];
    updatedAt: string;
    reason: string;
    disposition?: string | null;
    evidence?: string[];
  }>;
  recordedOutcomes: Array<{
    company: string;
    title: string;
    url?: string;
    applyUrl: string | null;
    recordedUrls?: string[];
    state: string;
    outcome?: string;
    disposition?: string | null;
    postingClosed?: boolean;
    updatedAt: string;
    attemptedAt?: string | null;
    submittedAt?: string | null;
    reason?: string | null;
    evidence?: string[];
  }>;
};
import { type FitCompanyApplicationHistory } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { normalizeUrl } from "../../postings/urls";
import { compactFitEvidenceText } from "./fit-evidence";
import {
  parseFitOutcomeJson as parseFitOutcomeJsonWithCompact,
  type ParsedFitOutcome,
} from "../../sends/ledger/posting-outcome-evidence";
export function parseFitOutcomeJson(
  raw: string | null,
): ParsedFitOutcome | null {
  return parseFitOutcomeJsonWithCompact(raw, compactFitEvidenceText);
}

export function fitCompanyHistoryContext(filterNames?: ReadonlySet<string>) {
  const working = new Map<string, MutableFitHistory>();
  const matchesCompany = (name: string): boolean =>
    Boolean(name) && (!filterNames || filterNames.has(name));

  const getFacts = (name: string): MutableFitHistory => {
    let facts = working.get(name);
    if (!facts) {
      facts = {
        priorPostingReads: [],
        priorSends: [],
        priorStops: [],
        recordedOutcomes: [],
      };
      working.set(name, facts);
    }
    return facts;
  };

  const safePostingUrl = (url: string): string | undefined =>
    sanitizeRecordedUrl(url) ?? undefined;
  const safeApplyPostingUrl = (url: string | null): string | null =>
    url ? (sanitizeRecordedUrl(url) ?? null) : null;

  const sendByJobId = new Map<
    number,
    MutableFitHistory["priorSends"][number]
  >();
  const stopByJobId = new Map<
    number,
    MutableFitHistory["priorStops"][number]
  >();
  const outcomeByJobId = new Map<
    number,
    MutableFitHistory["recordedOutcomes"][number]
  >();
  const representedLedgerKeysByJobId = new Map<number, Set<string>>();
  const markRepresentedLedgerKey = (
    jobId: number,
    parsed: ParsedFitOutcome | null,
  ) => {
    if (!parsed) return;
    let keys = representedLedgerKeysByJobId.get(jobId);
    if (!keys) {
      keys = new Set<string>();
      representedLedgerKeysByJobId.set(jobId, keys);
    }
    if (parsed.idempotencyKey) keys.add(`idem:${parsed.idempotencyKey}`);
    if (parsed.preflightId) keys.add(`pf:${parsed.preflightId}`);
  };
  const isRepresentedLedgerKey = (
    jobId: number,
    parsed: ParsedFitOutcome,
  ): boolean => {
    const keys = representedLedgerKeysByJobId.get(jobId);
    if (!keys) return false;
    return Boolean(
      (parsed.idempotencyKey && keys.has(`idem:${parsed.idempotencyKey}`)) ||
      (parsed.preflightId && keys.has(`pf:${parsed.preflightId}`)),
    );
  };
  const knownJobUrls = new Map<number, Set<string>>();
  const registerKnownUrls = (
    jobId: number,
    url: string | undefined,
    applyUrl: string | null,
  ): Set<string> => {
    let set = knownJobUrls.get(jobId);
    if (!set) {
      set = new Set(
        [url, applyUrl]
          .filter((value): value is string => Boolean(value))
          .map(normalizeUrl),
      );
      knownJobUrls.set(jobId, set);
    }
    return set;
  };

  const settledIdempotencyKeys = new Set<string>();
  const settledPreflightIds = new Set<string>();
  return {
    working,
    matchesCompany,
    getFacts,
    safePostingUrl,
    safeApplyPostingUrl,
    sendByJobId,
    stopByJobId,
    outcomeByJobId,
    markRepresentedLedgerKey,
    isRepresentedLedgerKey,
    registerKnownUrls,
    settledIdempotencyKeys,
    settledPreflightIds,
  };
}
export type FitCompanyHistoryContext = ReturnType<
  typeof fitCompanyHistoryContext
>;
