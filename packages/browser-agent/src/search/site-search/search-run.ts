import { traceSafe } from "@nestor/core/run-trace";
import { createContextParts } from "@nestor/agent-runtime";
import type { JobPosting } from "@nestor/contracts";
import type { Page } from "playwright";
import type { JobExtractor, LLMClient } from "../../agent/contracts";
import { createPageTools } from "../../page-tools/page-tools";
import { requestedListingRejectionSchema } from "./requested-listing-verification";
import type { AgentConfig, AgentProgress } from "../../agent/types";
import type { SearchResultCache } from "./search-result-cache";
import { createAgentPaginationProgressTracker } from "../paging/undated-pages";
import { createBotCheckTracker } from "../shared/bot-check";
import type { AnnotatedKnownView } from "../shared/known-postings";
import { fingerprint } from "../shared/job-identity";
import { annotateKnownPostingsOnObservation } from "../shared/known-on-page";
import {
  preWriterConflictRule,
  PRE_WRITER_AVAILABILITY,
} from "../../agent/person-eligibility";
import { createSearchViewDescriber } from "./observation-view";
import type {
  ApplyFormObservation,
  ApplyPageHands,
} from "../../page/page-types";
import { jobKey } from "../shared/known-postings";

export interface PageApiReadResult {
  body: string;
  ok: boolean;
  metadata: {
    url: string;
    status: number;
    statusText: string;
    contentType: string | null;
    redirectLocation: string | null;
  };
}

export interface JobSearchAgentInput {
  modelContextWindowTokens?: number | undefined;
  resultCache?: SearchResultCache;
  hands: ApplyPageHands;
  /** The live page, for posting links handed to the extractor. Optional in tests. */
  page?: Page;
  /** Non-Playwright rendered HTML reader for compact-first inventory collection. */
  readRenderedDocument?: () => Promise<{ url: string; html: string }>;
  /** Non-Playwright GET-only page API reader sharing the browser session. */
  readPageApi?: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<PageApiReadResult>;
  /** Non-Playwright challenge-element probe for bot-check interstitial detection. */
  hasChallengeElement?: () => Promise<boolean>;
  config: AgentConfig;
  llmClient: LLMClient;
  jobExtractor: JobExtractor;
  onProgress?: (progress: AgentProgress) => void;
  signal?: AbortSignal;
  now?: () => Date;
}

export type ExtractedJobs = Awaited<
  ReturnType<JobExtractor["extractJobsFromPage"]>
>;

/** What the plain page read found before the model took over. */
export interface FirstListings {
  jobs: JobPosting[];
  pendingKeys: Set<string>;
  notes: string[];
  renderedPages: string[];
  remainingWork: string[];
}

export type PagePartRead = { jobs: ExtractedJobs; failures: string[] };

/** What one search of a site was started with. */
class SearchRunStart {
  readonly input: JobSearchAgentInput;
  readonly hands: ApplyPageHands;
  readonly now: () => Date;
  readonly llmClient: LLMClient;
  readonly first: FirstListings;

  constructor(
    input: JobSearchAgentInput,
    hands: ApplyPageHands,
    now: () => Date,
    llmClient: LLMClient,
    first: FirstListings,
  ) {
    this.input = input;
    this.hands = hands;
    this.now = now;
    this.llmClient = llmClient;
    this.first = first;
  }
}

/** Everything one site search remembers while the model works on it. */
export class SearchRun extends SearchRunStart {
  readonly config = this.input.config;

  readonly today = this.now().toISOString().slice(0, 10);

  readonly isSourceCheck = Boolean(this.config.promptContext.taskPacket);

  readonly siteLabel = this.config.promptContext.siteLabel;

  readonly pendingMechanical = this.first.pendingKeys;

  remainingWork = this.first.remainingWork;

  readonly collected: JobPosting[] = [];

  readonly paginationProgress = createAgentPaginationProgressTracker();

  readonly known = new Set<string>();

  readonly explicitRejectionKeys = new Set<string>();

  readonly catalogKeys =
    this.config.sourceCatalogComplete && this.config.sourceCatalog
      ? new Set(this.config.sourceCatalog.map(jobKey))
      : null;

  readonly inspectedCatalog = new Map<string, JobPosting>();

  readonly coveredPageKeys = new Set<string>();

  readonly inspectedPageUrls: string[] = [];

  readonly lastReadMovementByUrl = new Map<string, number>();

  // Addresses the model said are not listing pages (sign-in, help, about).
  readonly nonListingUrls = new Set<string>();

  pageMovementRevision = 0;

  readonly outsideCatalog = new Set<string>();

  outsideCatalogAttempts = 0;

  duplicateListings = 0;

  readonly duplicateKeys = new Set<string>();

  readonly duplicateListingPageUrls: string[] = [];

  readonly unreadableListings: Array<{
    title: string;
    url: string;
    category: "unreadable";
    reason: string;
  }> = [];

  // Cache completed parts and retain each partial batch for any later retry.
  readonly pageReadCache = new Map<string, PagePartRead>();

  // Skip re-extracting an identical unchanged page content hash within one run.
  readonly wholePageReadCache = new Map<
    string,
    { pageUrl: string; found: ExtractedJobs; allLinkedOnPage: boolean }
  >();

  // Different filter routes can show identical cards. Reuse only exact text
  // and absolute link evidence, with every returned posting linked there.
  readonly linkedPartReads = new Map<string, ExtractedJobs>();

  readonly pendingPageReads = new Map(
    this.config.resumeCheckpoint?.unreadPages?.map(({ url, parts }) => [
      url,
      parts,
    ]),
  );

  readonly seenPageContent = new Set<string>();

  readonly seenPartContent = new Set<string>();

  readonly seenLinkReads = new Set<string>();

  pageContentRevision = 0;

  readContentRevision = 0;

  decisionRevision = 0;

  checkpointRevision = this.config.resumeCheckpoint?.revision ?? 0;

  readonly notes: string[] = [...this.first.notes];

  deferredWork = this.config.resumeCheckpoint?.deferredWork ?? [];

  readonly safeVisitedUrls = new Set(this.first.renderedPages);

  visitedChecked = 0;

  readonly resumeUrl = this.config.resumeCheckpoint?.lastStableUrl ?? "";

  lastCheckpointUrl =
    traceSafe(this.resumeUrl) === this.resumeUrl ? this.resumeUrl : "";

  observationRevision = 0;

  readonly contextParts = createContextParts();

  readonly sourceIdForKnownLookup =
    this.config.promptContext.searchRequest?.sourceIds?.[0];

  readonly knownViewAnnotations = new WeakMap<
    ApplyFormObservation,
    AnnotatedKnownView
  >();

  readonly views = createSearchViewDescriber({
    keepImageEvidence: Boolean(this.config.requestedListing),
    storeHiddenControls: (...args) => storePageRead(this, ...args),
    // Every search can retrieve the exact view by id. Keep a large
    // landing page out of subsequent turns, just as for scroll results.
    storeOversizedView: (...args) => storePageRead(this, ...args),
    knownCoverageOf: (page) => this.knownViewAnnotations.get(page),
  });

  readonly pageViews = {
    describe: (page: ApplyFormObservation) =>
      withCheckProgress(this, this.views.describe(page)),
    describeScroll: (page: ApplyFormObservation) =>
      withCheckProgress(
        this,
        this.views.describe(page, (...args) => storePageRead(this, ...args)),
      ),
    describeFull: (page: ApplyFormObservation) =>
      withCheckProgress(this, this.views.pinView(page)),
  };

  readonly pageTools = createPageTools(
    {
      ...this.hands,
      readText: (ref) =>
        !ref && this.hands.readLinkedText
          ? this.hands.readLinkedText()
          : this.hands.readText(ref),
      observe: async () => {
        let observation = await this.hands.observe();
        // A page that has not drawn yet (an app shell still fetching its
        // list) is looked at again after a moment, rather than spending a
        // model turn on "wait".
        for (
          let settles = 0;
          settles < BLANK_PAGE_SETTLES && isBlankPage(observation);
          settles += 1
        ) {
          await this.hands.wait(BLANK_PAGE_SETTLE_MS);
          observation = await this.hands.observe();
        }
        if (this.hands.readLinkedText)
          observation = {
            ...observation,
            bodyTextExcerpt: await this.hands.readLinkedText(),
          };
        this.observationRevision += 1;
        // A new URL alone is not progress. New cards, controls, or filter
        // values are evidence even when no listing has been kept yet.
        const content = fingerprint({
          text: observation.bodyTextExcerpt,
          links: observation.links.map(({ label, href }) => ({ label, href })),
          controls: observation.controls,
          actions: observation.actions,
          clickables: observation.clickables,
        });
        if (!this.seenPageContent.has(content)) {
          this.seenPageContent.add(content);
          this.pageContentRevision += 1;
        }
        if (
          !this.isSourceCheck &&
          !this.config.requestedListing &&
          (this.config.lookupKnownUrls || this.known.size > 0)
        ) {
          try {
            const annotated = await annotateKnownPostingsOnObservation(
              observation,
              this.config.lookupKnownUrls,
              this.known,
              this.sourceIdForKnownLookup,
            );
            this.knownViewAnnotations.set(observation, annotated);
          } catch {
            // Keep raw observation usable if known-posting lookup fails transiently.
          }
        }
        return observation;
      },
    },
    this.pageViews,
  );

  readonly trackBotCheck = createBotCheckTracker();

  botCheckObservation: ApplyFormObservation | null = null;

  readonly resumedVisitedUrls = [
    ...(this.config.resumeCheckpoint?.visitedUrls ?? []),
  ];

  initialIndex: ApplyFormObservation | null = null;

  initialIndexFingerprint: string | null = null;

  steps = 0;

  checkpointQueue: Promise<void> = Promise.resolve();

  readonly isPreWriterVerification =
    this.config.requestedListing?.verifyEligibility === true;

  readonly rejectionCategories = requestedListingRejectionSchema(
    this.isPreWriterVerification,
  );

  readonly verificationRules = `${PRE_WRITER_AVAILABILITY} ${preWriterConflictRule(this.config.requestedListing?.eligibilityConflictPolicy)}`;

  readonly apiJson = new Map<string, unknown>();
}

const BLANK_PAGE_SETTLES = 4;

const BLANK_PAGE_SETTLE_MS = 1_500;

/**
 * A page with nothing drawn on it yet: no links, fields, buttons or headings
 * and almost no text. Structure only; a bot check or an empty results page
 * has words on it and reads as a page.
 */
function isBlankPage(observation: ApplyFormObservation): boolean {
  return (
    !observation.links.some((link) => link.visible) &&
    !observation.controls.some((control) => control.visible) &&
    !observation.actions.some((action) => action.visible) &&
    !observation.clickables.some((entry) => entry.visible) &&
    observation.headings.length === 0 &&
    observation.bodyTextExcerpt.trim().length < 80
  );
}

/**
 * Preferred UTF-16 character chunk size for lossless `read_context_part`
 * snapshots (such as large `read_page_api` responses and hidden-control dumps).
 * Sized so ~100 KB API responses read in 1-2 turns instead of 13 while
 * `createContextParts` still clamps to the active model window and halves on
 * provider input-limit recovery.
 */
export const SEARCH_CONTEXT_PART_CHARS = 112_000;

export function storePageRead(run: SearchRun, text: string) {
  return run.contextParts.store(text, SEARCH_CONTEXT_PART_CHARS);
}

export function sampleCount(run: SearchRun) {
  return `Recorded verification samples so far: ${run.collected.length}.`;
}

export function withCheckProgress(run: SearchRun, view: string) {
  return run.isSourceCheck ? `${sampleCount(run)}\n${view}` : view;
}
