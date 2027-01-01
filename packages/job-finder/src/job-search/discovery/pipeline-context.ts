import type {
  ListingCard,
  ReadListingResult,
  SourceInventory,
} from "@nestor/contracts";
import type { createSearchSourcesStore } from "@nestor/db/job-store";
import type { createCardWaves } from "./card-waves";
import type { createFitQueue } from "../fit-queue";
import { type SourceWork } from "../run/source-work";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "./job-search-runner-contracts";

export interface PipelineInput {
  deps: JobSearchRunnerDeps;
  context: JobSearchContext;
  searchId: string;
  settings: Parameters<
    JobSearchRunnerDeps["engine"]["screenCards"]
  >[0]["settings"];
  signal: AbortSignal;
  fits: ReturnType<typeof createFitQueue>;
  sources: Map<string, SourceWork>;
  write(source: SourceWork): void;
  settled(source: SourceWork): void;
  count(increments: {
    found?: number;
    added?: number;
    merged?: number;
    alreadySaved?: number;
  }): void;
  needsAccess(
    source: SourceWork,
    reason: string,
    blockedBy?: SourceInventory["blockedBy"],
    parkedHandoff?: boolean,
  ): void;
  browser(
    source: SourceWork,
    work: (signal: AbortSignal) => Promise<void>,
    kind?: "collect" | "read",
  ): void;
  onPersistentRateLimit?: (continuation: {
    source: SourceWork;
    url: string;
    pacingHost: string;
    retryAfterMs: number;
    retryAt: number;
  }) => void;
  onMissingSource?: (report: {
    stage: string;
    sourceId: string;
    count: number;
    urls: string[];
    indexUrl?: string;
  }) => void;
}

export type PipelineStore = ReturnType<typeof createSearchSourcesStore>;
export type PipelineWaves = ReturnType<typeof createCardWaves>;
export type NoteMissingSource = (
  stage: string,
  sourceId: string,
  count: number,
  details?: { cards?: readonly ListingCard[]; indexUrl?: string },
) => void;
export type CountPreviouslySaved = (ids: readonly number[]) => void;
export type ListingReadQueue = (
  cards: readonly ListingCard[],
  read: (cards: readonly ListingCard[]) => Promise<void>,
) => void;
export type FinishRead = (
  cards: readonly ListingCard[],
  result: ReadListingResult,
  acknowledge?: boolean,
) => void;
export type AcceptCards = (
  source: SourceWork,
  cards: readonly ListingCard[],
  fromDirectory?: boolean,
) => Promise<void>;
export interface CardEvidenceState {
  lateClosedKeys: Set<string>;
  lateRejectedKeys: Set<string>;
  lateCardUpdates: Map<string, ListingCard>;
  savedInRunKeys: Set<string>;
  savedInRunIds: Map<string, number>;
  savedInRunAddedIds: Map<string, number>;
}
