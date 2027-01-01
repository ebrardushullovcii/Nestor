import { type ListingCard } from "@nestor/contracts";
import { type JobStore } from "@nestor/db/job-store";
import { cardPayMatchesSavedSalary, extractCardPay } from "./card-pay";
import { type KnownPostingStatus } from "../known-postings/known-posting-types";
import { normalizeKnownUrl, findJobIdByKnownUrl } from "../known-postings/known-posting-url";
import {
  UNSTATED,
  normalizeText,
  sameEmployer,
  browserCardTitleMatches,
} from "../known-postings/known-posting-names";
import {
  type StoredJobState,
  loadJobState,
  postingNumberState,
} from "../known-postings/stored-posting-state";
import { isUnstatedLocation, parseLocation } from "../known-postings/parse-posting-location";
import { browserCardLocationMatches } from "../known-postings/match-posting-location";
import {
  extractCardTextWorkModes,
  browserCardWorkModesMatch,
} from "./browser-card-work-modes";

type BrowserReadSkipReason =
  | "locked_stage_or_application"
  | "unchanged_v3_evidence"
  | "unchanged_browser_card";

/**
 * Marks a card produced by LLM browser-page extraction (`extractJobsFromPage`
 * without a full detail fetch) with a serializable boolean so the marker
 * survives shallow spreads (`{ ...card }`) and SQLite `search_listing_queue`
 * JSON round-trips.
 */
export function markBrowserExtractedCard<T extends ListingCard>(card: T): T {
  card.browserExtracted = true;
  return card;
}

function isBrowserExtractedCard(card: ListingCard): boolean {
  return Boolean(card.browserExtracted);
}

interface SkippedBrowserRead {
  card: ListingCard;
  jobId: number;
  foundBy: string | null;
  status: KnownPostingStatus;
  reason: BrowserReadSkipReason;
}

function findEvidenceByKnownUrl(
  findEvidence: ReturnType<JobStore["sql"]>,
  normalizedUrl: string,
  sourceId: string,
): { fingerprint: string } | undefined {
  const direct = findEvidence.get(normalizedUrl, sourceId) as
    | { fingerprint: string }
    | undefined;
  if (direct || normalizedUrl.startsWith("www.")) return direct;
  return findEvidence.get(`www.${normalizedUrl}`, sourceId) as
    | { fingerprint: string }
    | undefined;
}

/**
 * True when an LLM-extracted browser-discovery card (whose free-form
 * `description` summary varies slightly across runs) matches an already
 * complete saved posting on every structured identity and material fact
 * (title, employer, location and work mode, stated pay, and open status).
 */
function browserCardMatchesCompleteStoredState(
  card: ListingCard,
  state: StoredJobState,
): boolean {
  if (
    !isBrowserExtractedCard(card) ||
    !state.complete ||
    card.closed ||
    card.searchRejection ||
    card.providerFacts ||
    card.listingText !== undefined
  ) {
    return false;
  }
  if (!browserCardTitleMatches(card.title, state.title, state.company)) {
    return false;
  }
  if (
    card.companyHint?.trim() &&
    !UNSTATED.has(normalizeText(card.companyHint)) &&
    !sameEmployer(state.company, card.companyHint)
  ) {
    return false;
  }
  const storedLocation = parseLocation(state.location);
  if (card.locationHint && !isUnstatedLocation(card.locationHint)) {
    if (
      !browserCardLocationMatches(
        card.locationHint,
        state.location,
        state.workModes,
      )
    ) {
      return false;
    }
  }
  const cardTextModes = extractCardTextWorkModes(card, storedLocation);
  if (
    cardTextModes.size > 0 &&
    !browserCardWorkModesMatch(
      { modes: cardTextModes },
      storedLocation,
      state.workModes,
    )
  ) {
    return false;
  }
  return browserCardPayMatches(card, state);
}

/**
 * Drops LLM-extracted browser cards from `refreshUrls` when they match an
 * already-complete saved row on every material structured fact (so minor LLM
 * card-summary wording drift does not trigger full re-screening, HTTP 403s,
 * and repeat browser detail reads for unchanged postings).
 */
export function filterUnchangedBrowserRefreshUrls(
  store: JobStore,
  cards: readonly ListingCard[],
  refreshUrls: readonly string[],
): string[] {
  if (refreshUrls.length === 0) return [];
  const cardByUrl = indexBrowserCardsByUrl(cards);
  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const stateCache = new Map<number, StoredJobState | null>();
  const kept: string[] = [];
  for (const url of refreshUrls) {
    const card = cardByUrl.get(url);
    if (!card || !isBrowserExtractedCard(card)) {
      kept.push(url);
      continue;
    }
    let state: StoredJobState | null = null;
    const normalizedCardUrl = normalizeKnownUrl(card.url);
    const byUrl = findJobIdByKnownUrl(findByKey, normalizedCardUrl);
    if (byUrl) {
      state = loadJobState(store, byUrl.job_id, stateCache);
    }
    if (!state && card.sourceJobId?.trim()) {
      const byId = findByKey.get(
        `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
      ) as { job_id: number } | undefined;
      if (byId) {
        const candidate = loadJobState(store, byId.job_id, stateCache);
        if (
          candidate &&
          (!card.companyHint?.trim() ||
            sameEmployer(candidate.company, card.companyHint))
        ) {
          state = candidate;
        }
      }
    }
    if (!state) {
      state = postingNumberState(
        store,
        {
          url: card.url,
          sourceId: card.sourceId,
          sourceJobId: card.sourceJobId,
          company: card.companyHint ?? card.providerFacts?.company,
        },
        stateCache,
      );
    }
    if (state && browserCardMatchesCompleteStoredState(card, state)) {
      continue;
    }
    kept.push(url);
  }
  return kept;
}

/**
 * Pre-read dedup guard executed before deferring or launching `readInBrowser`.
 *
 * Skips any non-closed card whose persisted DB row is:
 * 1. Locked past `found` (`stage IN ('shortlisted', 'resume', 'applied', 'hidden')`)
 *    or holding an active/terminal application or effective submitted ledger outcome.
 * 2. An already-complete `found` posting whose `v3:` card evidence and stored
 *    record fingerprint are unchanged (and whose apply link needs no follow).
 */
export function partitionBrowserReadCards(
  store: JobStore,
  cards: readonly ListingCard[],
): {
  read: ListingCard[];
  skipped: SkippedBrowserRead[];
} {
  if (cards.length === 0) return { read: [], skipped: [] };

  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const findEvidence = store.sql(
    "SELECT fingerprint FROM listing_card_evidence WHERE url = ? AND source_id = ?",
  );
  const stateCache = new Map<number, StoredJobState | null>();
  const read: ListingCard[] = [];
  const skipped: SkippedBrowserRead[] = [];

  for (const card of cards) {
    // Always keep explicitly closed cards so closure retirement runs.
    if (card.closed) {
      read.push(card);
      continue;
    }

    const normalizedUrl = normalizeKnownUrl(card.url);
    let state: StoredJobState | null = null;

    const byUrl = findJobIdByKnownUrl(findByKey, normalizedUrl);
    if (byUrl) {
      state = loadJobState(store, byUrl.job_id, stateCache);
    }

    state = findCardBySourceId(card, state, {
      findByKey,
      store,
      stateCache,
    });

    state = findCardByApplyUrl(card, normalizedUrl, state, {
      findByKey,
      store,
      stateCache,
    });

    // A retitled address of a saved posting carries its board number.
    if (!state)
      state = postingNumberState(
        store,
        {
          url: card.url,
          sourceId: card.sourceId,
          sourceJobId: card.sourceJobId,
          company: card.companyHint ?? card.providerFacts?.company,
        },
        stateCache,
      );

    if (!state) {
      read.push(card);
      continue;
    }

    if (state.locked) {
      skipped.push({
        card,
        jobId: state.id,
        foundBy: state.foundBy,
        status: state.status,
        reason: "locked_stage_or_application",
      });
      continue;
    }

    if (state.complete) {
      const prior = findEvidenceByKnownUrl(
        findEvidence,
        normalizedUrl,
        card.sourceId,
      );
      if (prior?.fingerprint.startsWith("v3:")) {
        const prepared = store.prepareListingCards([card]);
        if (prepared.refreshUrls.length === 0) {
          skipped.push({
            card,
            jobId: state.id,
            foundBy: state.foundBy,
            status: state.status,
            reason: "unchanged_v3_evidence",
          });
          continue;
        }
      }
      if (browserCardMatchesCompleteStoredState(card, state)) {
        skipped.push({
          card,
          jobId: state.id,
          foundBy: state.foundBy,
          status: state.status,
          reason: "unchanged_browser_card",
        });
        continue;
      }
    }

    read.push(card);
  }

  return { read, skipped };
}
function browserCardPayMatches(
  card: ListingCard,
  state: StoredJobState,
): boolean {
  const cardPay = extractCardPay(card.text);
  if (cardPay.length > 0) {
    // Newly stated pay, or a different amount, currency or period.
    const saved = state.salaryText?.trim();
    if (!saved || !cardPayMatchesSavedSalary(cardPay, saved)) return false;
  }
  return true;
}

interface CardStateLookup {
  findByKey: ReturnType<JobStore["sql"]>;
  store: JobStore;
  stateCache: Map<number, StoredJobState | null>;
}

function findCardBySourceId(
  card: ListingCard,
  state: StoredJobState | null,
  { findByKey, store, stateCache }: CardStateLookup,
): StoredJobState | null {
  if (!state && card.sourceJobId?.trim()) {
    const byId = findByKey.get(
      `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
    ) as { job_id: number } | undefined;
    if (byId) {
      const candidate = loadJobState(store, byId.job_id, stateCache);
      if (
        candidate &&
        (!card.companyHint?.trim() ||
          sameEmployer(candidate.company, card.companyHint))
      ) {
        state = candidate;
      }
    }
  }
  return state;
}

function findCardByApplyUrl(
  card: ListingCard,
  normalizedUrl: string,
  state: StoredJobState | null,
  { findByKey, store, stateCache }: CardStateLookup,
): StoredJobState | null {
  if (!state && card.providerFacts?.applyUrl?.trim()) {
    const normalizedApply = normalizeKnownUrl(card.providerFacts.applyUrl);
    if (normalizedApply !== normalizedUrl) {
      const byApply = findByKey.get(`url:${normalizedApply}`) as
        | { job_id: number }
        | undefined;
      if (byApply) {
        const candidate = loadJobState(store, byApply.job_id, stateCache);
        if (
          candidate &&
          normalizeText(candidate.title) === normalizeText(card.title) &&
          sameEmployer(candidate.company, card.providerFacts.company)
        ) {
          state = candidate;
        }
      }
    }
  }
  return state;
}

function indexBrowserCardsByUrl(cards: readonly ListingCard[]) {
  const cardByUrl = new Map<string, ListingCard>();
  for (const card of cards) {
    if (!cardByUrl.has(card.url)) cardByUrl.set(card.url, card);
  }
  return cardByUrl;
}
