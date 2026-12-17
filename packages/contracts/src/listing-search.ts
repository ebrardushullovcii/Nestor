import type { CandidateProfile, SavedOptionFallback } from "./profile";
import type { FoundJob, JobDetail, JobFitUpdate } from "./jobs";
import type { ResumePostingResult } from "./resumes";
import type {
  DeferredDiscoveryWork,
  JobPosting,
  PriorSearchCoverage,
} from "./discovery";
import type {
  JobSearchGoals,
  ReadDiscoveryPostingPage,
} from "./job-search-engine";

interface FitHistoryPosting {
  company: string;
  title: string;
  url?: string;
  applyUrl: string | null;
  /** Additional recorded employer/form URLs from application details or send outcomes. */
  recordedUrls?: readonly string[];
}

export interface FitCompanyRecordedOutcome extends FitHistoryPosting {
  /** Effective state or outcome (e.g. failed, blocked, skipped, uncertain, closed, needs_you, not_submitted, tracker:rejected). */
  state: string;
  /** Original send-ledger outcome when sourced from send_outcomes (e.g. outcome_uncertain, not_submitted, failed). */
  outcome?: string;
  disposition?: string | null;
  postingClosed?: boolean;
  updatedAt: string;
  attemptedAt?: string | null;
  submittedAt?: string | null;
  reason?: string | null;
  /** Compacted recorded evidence summaries from submission_outcome_json, send_outcomes, or tracker events. */
  evidence?: readonly string[];
}

/** Candidate history retrieved by employer name, with identities for comparison. */
export interface FitCompanyApplicationHistory {
  /** Earlier observations from reading a vacancy before an application existed. */
  priorPostingReads?: readonly (FitHistoryPosting &
    ResumePostingResult & {
      updatedAt: string;
    })[];
  priorSends: readonly (FitHistoryPosting & {
    submittedAt: string | null;
    evidence?: readonly string[];
  })[];
  priorStops: readonly (FitHistoryPosting & {
    updatedAt: string;
    reason: string;
    disposition?: string | null;
    evidence?: readonly string[];
  })[];
  /** Additional recorded employer outcomes (failed, blocked, uncertain, closed, send_outcomes, tracker). */
  recordedOutcomes?: readonly FitCompanyRecordedOutcome[];
}

/** Observed list-page evidence. No fit or preference filtering has happened. */
export interface ListingCard {
  url: string;
  title: string;
  text: string;
  /** Fingerprint of the title facts read by profession screening. */
  cardFingerprint: string;
  sourceId: string;
  sourceLabel: string;
  /** Stable own-card evidence, carried through the read to persistence. */
  evidenceFingerprint?: string;
  /** Complete body from an authoritative provider feed; avoids a second GET. */
  listingText?: string;
  /** An already-read detail page, when a source URL itself was a vacancy. */
  listingPage?: Awaited<ReturnType<ReadDiscoveryPostingPage>>;
  /** Visible card facts; detail reading must corroborate the employer. */
  companyHint?: string;
  locationHint?: string;
  sourceJobId?: string;
  /** True when extracted from a browser listing summary without a full detail fetch. */
  browserExtracted?: boolean;
  postedAt?: string;
  /** Preserve authored ages independently of the absolute publication date. */
  postedAtText?: string;
  postedAtObservedAt?: string;
  closed?: boolean;
  /**
   * True when collected from an active-openings feed whose catalog contains
   * only currently open requisitions (so posting date is factual age, not an
   * archive staleness cutoff).
   */
  listsOnlyActiveOpenings?: boolean;
  /** A collection-model decision for this search. Do not schedule a detail read. */
  searchRejection?: NonNullable<JobPosting["searchRejection"]>;
  /** Authoritative provider fields, mechanically read with its complete body. */
  providerFacts?: Pick<
    FoundJob,
    | "company"
    | "location"
    | "workModes"
    | "employmentType"
    | "salaryText"
    | "applyUrl"
    | "postedAt"
    | "facts"
  >;
}

export interface SeenListingCard {
  url: string;
  cardFingerprint: string;
  roleGoalsKey: string;
  /** The model's profession verdict on this card; either is final. */
  verdict: "unrelated" | "related";
}

export interface RoleScreenWorkPlaces {
  location?: string | null;
  currentCity?: string | null;
  currentRegion?: string | null;
  currentCountry?: string | null;
  timeZone?: string | null;
  candidateOffsetsAtUtcNoon?: Record<string, string>;
  citizenshipCountries?: readonly string[];
  workEligibility?: {
    authorizedWorkCountries: readonly string[];
    requiresVisaSponsorship?: boolean | null;
    willingToRelocate?: boolean | null;
    willingToTravel?: boolean | null;
    preferredRelocationRegions?: readonly string[];
    remoteEligible?: boolean | null;
    workAuthorizationInOwnWords?: string | null;
    limitedWorkPermissions?: readonly {
      country: string;
      conditions: string;
      requiresFutureSponsorship?: boolean | null;
    }[];
  };
  locations?: readonly string[];
  excludedLocations?: readonly string[];
  workModes?: readonly string[];
  remoteCountsAsAnyLocation?: boolean;
  spokenLanguages?: readonly {
    language: string;
    proficiency?: string | null;
    notes?: string | null;
  }[];
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  savedAnswers?: readonly SavedFitAnswer[];
}

export interface RoleScreenGoals {
  targetRoles: readonly string[];
  relatedRoles: readonly string[];
  strategy: "target_roles" | "related_roles" | "wide_net";
  request?: string;
  /** Where the person lives, may work, speaks languages and would move. */
  workPlaces?: RoleScreenWorkPlaces;
}

export interface SourceInventory {
  lane?: "http" | "browser";
  provider?: string;
  cards: ListingCard[];
  pagesRead: number;
  complete: boolean;
  /** An inventory page explicitly reported no open positions, rather than an empty/loading shell. */
  emptyConfirmed?: boolean;
  notes: string[];
  needsYou?: boolean;
  /** Access issue reported by the browser search agent after attempting it. */
  blockedBy?: "sign_in" | "security_check" | "manual_step";
  /** An observed HTTP 401/403 or explicit sign-in wall; browser reading may still resolve it. */
  accessBlocked?: boolean;
  /** The HTTP lane defers interaction to the separate browser queue. */
  requiresBrowser?: boolean;
  /**
   * Part of this inventory was collected earlier in the search, before a
   * restart; those cards were accepted then and are not repeated in cards.
   */
  resumed?: boolean;
  /**
   * The collection ended on an error or outage before it finished. Its
   * cards so far are kept; it is our failure, so the source is tried again.
   */
  cutShort?: boolean;
  /**
   * Listings observed on the source that were skipped during collection because
   * their parsed posting date was strictly older than the active postedWithin
   * cutoff.
   */
  outsideWindowCount?: number;
  /**
   * Collection stopped cleanly at a chronological date-window or Quick-refresh
   * already-seen boundary rather than walking every historical archive page.
   * Restored queued cards from an earlier run are not assumed deleted from the site.
   */
  stoppedAtBoundary?: boolean;
  /**
   * True when the collector adapter lists only currently open active
   * requisitions rather than a historical archive feed.
   */
  listsOnlyActiveOpenings?: boolean;
}

/**
 * Index pages a search has finished collecting on one source, kept across a
 * restart. A page in the log is not read again: its cards were accepted, and
 * the collection continues from the pages it led to.
 */
export interface IndexPageLog {
  /** All finished addresses, including redirect destinations. */
  urls(): Iterable<string>;
  /** The pages this finished page led to, or null when it is not in the log. */
  links(url: string): readonly string[] | null;
  /** Records a page once its cards are accepted. */
  record(url: string, finalUrl: string, links: readonly string[]): void;
}

/**
 * Where a browser collection of one source had got to, kept across a
 * restart so the next run continues from that page with these facts.
 */
export interface SourceNavigationProgress {
  /** The page the collection had reached. */
  currentUrl: string;
  /** Pages it had loaded, in order. */
  visitedUrls: string[];
  /** Listing cards it had collected; they are kept. */
  collected: number;
  stepCount: number;
  savedAt: string;
  /** The model's instructions for pages, cards or cursors still to read. */
  remainingWork?: string[];
  deferredWork?: DeferredDiscoveryWork[];
  priorCoverage?: PriorSearchCoverage;
  /** Pages whose extraction reported unread parts. */
  unreadPages?: { url: string; parts: number }[];
  /** Set when the collection ended: how it ended, for a restart to reuse. */
  outcome?: {
    complete: boolean;
    pagesRead: number;
    notes: string[];
  };
}

export interface ListingSearchReader {
  readPage: ReadDiscoveryPostingPage;
  signal?: AbortSignal;
}

/** The runner merges these sightings before passing unscored jobs to fit. */
export interface ReadListingResult {
  jobs: FoundJob[];
  failures: Array<{
    url: string;
    reason: string;
    needsYou?: boolean;
    blockedBy?: "sign_in" | "security_check" | "manual_step";
    requiresBrowser?: boolean;
    /**
     * The host rate-limited this listing (e.g. HTTP 429) beyond inline retries.
     * Requeue it for a later pass instead of dropping it or pushing it to the browser.
     */
    rateLimited?: boolean;
    retryAfterMs?: number;
    pacingHost?: string;
  }>;
  /**
   * Supplied addresses the reader found to be an index of several vacancies
   * (a category, directory or results list). Their postings are collected
   * from the index; the index itself is neither a vacancy nor a failed read.
   */
  indexes?: Array<{ requestedUrl: string; indexUrl: string }>;
  /**
   * Supplied addresses the site answered as removed (HTTP 404 or 410). They
   * are recorded closed without a model read; they are not failed reads.
   */
  closed?: string[];
}

/** One answer the person gave to an earlier application question. */
export interface SavedFitAnswer {
  question: string;
  answer: string;
  /** Original answer update time in milliseconds, as in Apply. */
  savedAt?: number;
  /** Set when the person gave it for applications in one country only. */
  country?: string;
  /** Set when the person gave it for one site only. */
  site?: string;
}

export interface SearchFitInput {
  request?: string;
  /** The person's posting-age filter for freshness reference. */
  postedWithin?: "week" | "month" | "any";
  profile: CandidateProfile;
  goals: JobSearchGoals;
  /** Confirmed global country-list rules, never a grant of work permission. */
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  /**
   * The person's confirmed saved answers, such as work authorization,
   * citizenship and sponsorship: facts for eligibility and requirements.
   */
  savedAnswers?: readonly SavedFitAnswer[];
  jobs: readonly JobDetail[];
  signal?: AbortSignal;
  onBatch?: (fits: JobFitUpdate[]) => Promise<void> | void;
}
