import { type ModelStreamEvent } from "@nestor/ai-providers";
import type { fitJobs } from "@nestor/browser-agent";
import {
  type JobDiscoveryTarget,
  type JobFitUpdate,
  type JobSearchSettings,
  type IndexPageLog,
  type ListingCard,
  type ModelTokenUsage,
  type ReadListingResult,
  type SeenListingCard,
  type SourceInventory,
  type SourceNavigationProgress,
} from "@nestor/contracts";
import { type JobSearchContext } from "../run/search-context";
import { type KnownPostingDetailsLookup } from "../known-postings/known-postings";

interface SearchInput {
  context: JobSearchContext;
  settings: JobSearchSettings;
  signal: AbortSignal;
}

/** The runner owns persistence and merging between these four steps. */
export interface JobSearchEngine {
  collectSource(
    input: SearchInput & {
      target: JobDiscoveryTarget;
      lane: "http" | "browser";
      onCards?: (cards: ListingCard[]) => Promise<void>;
      message(text: string): void;
      knownUrls(urls: readonly string[]): readonly string[];
      lookupKnownPostings?: KnownPostingDetailsLookup;
      seenUrls?(
        cards: readonly Pick<SeenListingCard, "url" | "cardFingerprint">[],
        roleGoalsKey: string,
      ): readonly string[];
      collectedUrls?(urls: readonly string[]): readonly string[];
      /** Live per-source screening counters for undated pagination progress facts. */
      screeningProgress?(): {
        screened: number;
        related: number;
        unrelated: number;
        seen: number;
      };
      /** Index page addresses this search has read on the site; pages read here are added. */
      indexPages?: Set<string>;
      /** Pages in indexPages are not read again: their cards are already collected. */
      skipReadIndexPages?: boolean;
      /** Index pages this search finished on the site, kept across restarts. */
      pageLog?: IndexPageLog;
      /** Where browser collections of this site had got to, by starting address. */
      navigation?: {
        read(startUrl: string): SourceNavigationProgress | null;
        save(startUrl: string, progress: SourceNavigationProgress): void;
      };
    },
  ): Promise<SourceInventory>;
  screenCards(
    input: SearchInput & {
      cards: readonly ListingCard[];
      knownUrls(urls: readonly string[]): readonly string[];
      refreshUrls?: readonly string[];
      seenCards(
        cards: readonly ListingCard[],
        roleGoalsKey: string,
      ): readonly SeenListingCard[];
      onRelated?: (cards: ListingCard[]) => Promise<void>;
      /** Each verdict, related or unrelated, as the model decides it. */
      onSeen?: (cards: SeenListingCard[]) => Promise<void> | void;
    },
  ): Promise<{
    related: ListingCard[];
    seen: SeenListingCard[];
    skipped: number;
    failed?: { url: string; reason: string }[];
    /** Listings the site answered as removed (HTTP 404 or 410). */
    gone?: string[];
  }>;
  readListings(input: {
    lane?: "http" | "browser";
    context?: JobSearchContext;
    cards: readonly ListingCard[];
    signal: AbortSignal;
    /**
     * Each finished group of cards with its complete result, as soon as it
     * is read; the returned result is then every group's together.
     */
    onRead?: (
      cards: readonly ListingCard[],
      result: ReadListingResult,
    ) => Promise<void>;
  }): Promise<ReadListingResult>;
  fitJobs(input: {
    /** Save complete judgments before another batch or repair can fail. */
    onBatch?: (fits: readonly JobFitUpdate[]) => Promise<void>;
    onStreamEvent?: (event: ModelStreamEvent) => void;
    onUsage?: (usage: ModelTokenUsage) => void;
    prefixWarm?: boolean;
    request?: string;
    postedWithin?: "week" | "month" | "any";
    assessmentDate?: string;
    jobs: Parameters<typeof fitJobs>[0]["jobs"];
    context: JobSearchContext;
    signal: AbortSignal;
  }): Promise<JobFitUpdate[]>;
  /** Wake queued browser page reads after searchPages concurrency increases. */
  wakeBrowserQueue?: () => void;
}
