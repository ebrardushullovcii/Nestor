import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
  type JobFinderAiClient,
  type ModelStreamEvent,
} from "@nestor/ai-providers";
import { createHash } from "node:crypto";
import { followBoardApplyLinks } from "./follow-apply-links";
import { AsyncLocalStorage } from "node:async_hooks";
import { traceSafe, withTraceScope } from "@nestor/core/run-trace";
import { fitWireContext } from "./fit-input";
import {
  buildRoleScreenWorkPlaces,
  cardScreeningFingerprint,
  collectSource,
  decideUndatedPaginationContinuation,
  listingCardFacts,
  listsOnlyActiveOpeningsForUrl,
  screenCards,
  selectRelevantDirectories,
  readListings,
  fitJobs,
  roleGoalsKey,
} from "@nestor/browser-agent";
import {
  createHttpPageReader,
  createHostQueue,
  type BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import {
  type JobDiscoveryTarget,
  type JobFitUpdate,
  type JobSearchSettings,
  SourceDebugPhaseEvidenceSchema,
  type IndexPageLog,
  type ListingCard,
  type ModelTokenUsage,
  type ReadListingResult,
  type SeenListingCard,
  type SourceInventory,
  type SourceNavigationProgress,
  type JobPosting,
  postingDateEvidenceOf,
} from "@nestor/contracts";
import type { JobSearchContext } from "./types";
import {
  listingFactsFromPosting,
  readListingInBrowser,
} from "../internal/browser-listing-read";
import { coalesceScreening } from "./coalesce-screening";
import {
  createKnownUrlLookupWithDetails,
  markBrowserExtractedCard,
  type KnownPostingDetailsLookup,
} from "./known-postings";

function cardDateFields(job: JobPosting) {
  const quote = postingDateEvidenceOf(job)?.card;
  return quote
    ? { postedAtText: quote.text, postedAtObservedAt: quote.observedAt }
    : {};
}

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

export function createListingSearchEngine(deps: {
  browserRuntime: Pick<
    BrowserSessionRuntime,
    "readRenderedPage" | "runAgentDiscovery"
  >;
  aiClient: JobFinderAiClient;
  /** Browser pages a search reads at once, read live: the Speed setting. */
  browserPages?: () => number;
}): JobSearchEngine {
  if (!deps.aiClient.chatWithTools)
    throw new Error("Search needs an available AI model.");
  const client = {
    chatWithTools: coalesceScreening(deps.aiClient.chatWithTools),
  };
  const modelContext = () => {
    const contextWindowTokens =
      deps.aiClient.getStatus("discovery").modelContextWindowTokens;
    return contextWindowTokens ? { contextWindowTokens } : {};
  };
  const onUsage = (usage: ModelTokenUsage, stage: string) =>
    console.info("[Job search AI]", JSON.stringify({ stage, ...usage }));
  const browser = createHostQueue({
    limit: () => deps.browserPages?.() ?? 2,
    perHost: 1,
  });
  const decisions = new Map<string, Map<string, boolean>>();
  const profiling = process.env.NESTOR_SEARCH_PROFILE === "1";
  const timing = (
    phase: string,
    startedAt: number,
    fields: Record<string, string | number | boolean>,
  ) => {
    if (profiling)
      console.info(
        "[Search timing]",
        JSON.stringify({
          phase,
          startedAt,
          durationMs: Date.now() - startedAt,
          ...fields,
        }),
      );
  };
  const reads = new AsyncLocalStorage<{ firstFetchAt?: number }>();
  const reader = createHttpPageReader({
    ...(profiling
      ? {
          fetch: (...args: Parameters<typeof fetch>) => {
            const read = reads.getStore();
            if (read) read.firstFetchAt ??= Date.now();
            return fetch(...args);
          },
        }
      : {}),
    readRendered: (url, options) => {
      const queuedAt = Date.now();
      const signal = options.signal ?? new AbortController().signal;
      return browser.run(new URL(url).hostname, signal, async () => {
        const startedAt = Date.now();
        let settleAt: number | null = null;
        let settleMs = 0;
        if (!deps.browserRuntime.readRenderedPage)
          throw new Error("Browser reading is unavailable.");
        try {
          return await deps.browserRuntime.readRenderedPage(url, {
            ...options,
            ...(profiling && options.ready
              ? {
                  ready: (html: string) => {
                    const ready = options.ready!(html);
                    if (!ready) settleAt ??= Date.now();
                    else if (settleAt !== null) {
                      settleMs += Date.now() - settleAt;
                      settleAt = null;
                    }
                    return ready;
                  },
                }
              : {}),
          });
        } finally {
          timing("browser_read", startedAt, {
            url: new URL(url).pathname,
            queueMs: startedAt - queuedAt,
            settleMs:
              settleMs + (settleAt === null ? 0 : Date.now() - settleAt),
          });
        }
      });
    },
  });
  const readPage: typeof reader = (url, options) => {
    if (!profiling || options.rendered) return reader(url, options);
    const startedAt = Date.now();
    const read: { firstFetchAt?: number } = {};
    return reads.run(read, async () => {
      try {
        return await reader(url, options);
      } finally {
        timing("http_read", startedAt, {
          url: new URL(url).pathname,
          queueMs: (read.firstFetchAt ?? Date.now()) - startedAt,
        });
      }
    });
  };

  const MS_PER_DAY = 86_400_000;
  const postedWithinDaysOf = (
    postedWithin: JobSearchSettings["postedWithin"],
  ): number | null =>
    postedWithin === "week" ? 7 : postedWithin === "month" ? 30 : null;
  const roleScreenGoalsFor = (
    context: JobSearchContext,
    settings: JobSearchSettings,
  ) => ({
    targetRoles: context.searchPreferences.targetRoles,
    relatedRoles: context.searchPreferences.jobFamilies,
    strategy:
      settings.depth === "thorough"
        ? ("wide_net" as const)
        : ("related_roles" as const),
    workPlaces: buildRoleScreenWorkPlaces({
      profile: context.profile,
      searchPreferences: context.searchPreferences,
      remoteCountsAsAnyLocation: context.remoteCountsAsAnyLocation ?? true,
      ...(context.countryOptionFallbacks?.length
        ? { countryOptionFallbacks: context.countryOptionFallbacks }
        : {}),
      ...(context.savedAnswers?.length
        ? { savedAnswers: context.savedAnswers }
        : {}),
    }),
    request: settings.note,
  });

  return {
    async collectSource(input) {
      const { target, signal, settings, context } = input;
      const browserPermissions = context.readBrowserPermissions
        ? await context.readBrowserPermissions()
        : context.browserPermissions;
      const browserAccessAuthorized =
        browserPermissions?.signIn === true ||
        browserPermissions?.createAccounts === true ||
        browserPermissions?.solveCaptchas === true;
      const artifact =
        context.sourceInstructionArtifacts.find(
          (artifact) =>
            artifact.targetId === target.id &&
            artifact.id === target.validatedInstructionId,
        ) ??
        context.sourceInstructionArtifacts.find(
          (artifact) =>
            artifact.targetId === target.id &&
            artifact.id === target.draftInstructionId,
        );
      const guidance = [
        ...(artifact?.navigationGuidance ?? []),
        ...(artifact?.searchGuidance ?? []),
        ...(target.customInstructions ? [target.customInstructions] : []),
      ];
      const toCards = (
        jobs: readonly JobPosting[],
        activeOpenings = false,
      ): ListingCard[] =>
        jobs.map((job) => {
          const card: ListingCard = {
            url: job.canonicalUrl,
            title: job.title,
            text: [job.title, job.company, job.location, job.description].join(
              "\n",
            ),
            cardFingerprint: createHash("sha256")
              .update(JSON.stringify(job.title.trim().toLowerCase()))
              .digest("hex")
              .slice(0, 32),
            sourceId: target.id,
            sourceLabel: target.label,
            ...(job.sourceJobId ? { sourceJobId: job.sourceJobId } : {}),
            ...(job.company && job.company !== "Company not stated on card"
              ? { companyHint: job.company }
              : {}),
            ...(job.location && job.location !== "Location not stated on card"
              ? { locationHint: job.location }
              : {}),
            ...(job.postedAt ? { postedAt: job.postedAt } : {}),
            postedAtObservedAt: job.discoveredAt,
            ...cardDateFields(job),
            ...(activeOpenings ? { listsOnlyActiveOpenings: true } : {}),
            ...(job.searchRejection?.category === "closed"
              ? { closed: true }
              : {}),
            ...(job.searchRejection
              ? { searchRejection: job.searchRejection }
              : {}),
            ...(job.listingDetailFetch?.outcome === "enriched"
              ? {
                  listingText: job.description,
                  providerFacts: {
                    company: job.company,
                    location: job.location,
                    workModes: job.workMode,
                    employmentType: job.employmentType ?? null,
                    salaryText: job.salaryText ?? null,
                    facts: {
                      ...listingFactsFromPosting(job, true),
                      postingDateEvidence: postingDateEvidenceOf(job),
                    },
                    applyUrl: job.applicationUrl ?? null,
                    postedAt: job.postedAt ?? null,
                  },
                }
              : {}),
          };
          return job.listingDetailFetch?.outcome === "enriched"
            ? card
            : markBrowserExtractedCard(card);
        });
      // The browser collector merges the fallback's cards and coverage. Keep
      // the model's access reason alongside that merged result.
      let blockedBy: SourceInventory["blockedBy"];
      let parkedSecurityCheck = false;
      const navigateFallback = async (
        portalUrl?: string,
      ): Promise<SourceInventory> => {
        if (!deps.browserRuntime.runAgentDiscovery)
          return {
            cards: [],
            pagesRead: 0,
            complete: false,
            notes: [
              "This site needs browser navigation, which is unavailable.",
            ],
          };
        // A restart continues this collection where it had got to;
        // its cards were accepted as they were collected.
        const earlier = input.navigation?.read(target.startingUrl) ?? null;
        if (earlier?.outcome?.complete)
          return {
            cards: [],
            pagesRead: earlier.outcome.pagesRead,
            complete: earlier.outcome.complete,
            notes: earlier.outcome.notes,
            resumed: true,
          };
        const startUrl = portalUrl ?? target.startingUrl;
        const activeOpeningsFallback =
          listsOnlyActiveOpeningsForUrl(target.startingUrl) ||
          (portalUrl ? listsOnlyActiveOpeningsForUrl(portalUrl) : false);
        const resumeUrl =
          earlier && /^https?:/iu.test(earlier.currentUrl)
            ? earlier.currentUrl
            : null;
        const progress = (update: Omit<SourceNavigationProgress, "savedAt">) =>
          input.navigation?.save(target.startingUrl, {
            ...update,
            savedAt: new Date().toISOString(),
          });
        // A partial finish may have only a stopping report. Empty arrays
        // must not hide it on Keep reading or send the run back through a
        // standalone rendered read of the last page.
        const remainingWork =
          earlier?.remainingWork?.length ||
          earlier?.deferredWork?.length ||
          earlier?.unreadPages?.length
            ? earlier.remainingWork
            : (earlier?.outcome?.notes ?? earlier?.remainingWork);
        const priorCoverage = earlier?.priorCoverage;
        // Matches the agent's fresh-entry prompt. Previous search evidence
        // does not mean this collection already accepted the pending URLs.
        const freshEntry =
          earlier?.priorCoverage &&
          !earlier.visitedUrls.length &&
          !earlier.collected &&
          !earlier.stepCount;
        const resumed = earlier && !freshEntry;
        let latest: Omit<SourceNavigationProgress, "savedAt"> = {
          currentUrl: resumeUrl ?? startUrl,
          visitedUrls: earlier?.visitedUrls ?? [],
          collected: earlier?.collected ?? 0,
          stepCount: earlier?.stepCount ?? 0,
          ...(remainingWork ? { remainingWork } : {}),
          ...(earlier?.deferredWork
            ? { deferredWork: earlier.deferredWork }
            : {}),
          ...(priorCoverage ? { priorCoverage } : {}),
          ...(earlier?.unreadPages ? { unreadPages: earlier.unreadPages } : {}),
        };
        const lookupKnownUrls = createKnownUrlLookupWithDetails({
          ...(resumed && input.collectedUrls
            ? { collectedUrls: (urls) => input.collectedUrls!(urls) }
            : {}),
          ...(input.lookupKnownPostings
            ? { lookupKnownPostings: input.lookupKnownPostings }
            : {}),
          sourceId: target.id,
        });
        const accepted = new Map<string, JobPosting>();
        // The runner bounds source navigation in its browser queue.
        // Do not also hold the detail-reader queue: a checkpoint can
        // wait for screening that needs a rendered detail of its own.
        const result = await deps.browserRuntime.runAgentDiscovery(
          "target_site",
          {
            ...(context.browserPermissions
              ? { browserPermissions: context.browserPermissions }
              : {}),
            ...(context.readIntendedAccountEmail
              ? {
                  readIntendedAccountEmail: context.readIntendedAccountEmail,
                }
              : {}),
            ...(context.readBrowserPermissions
              ? {
                  readBrowserPermissions: context.readBrowserPermissions,
                }
              : {}),
            ...(context.savedAnswers?.length
              ? { savedAnswers: context.savedAnswers }
              : {}),
            ...(context.countryOptionFallbacks?.length
              ? { countryOptionFallbacks: context.countryOptionFallbacks }
              : {}),
            inventoryOnly: true,
            ...(portalUrl ? { afterRenderedRead: true } : {}),
            ...(lookupKnownUrls ? { lookupKnownUrls } : {}),
            ...(earlier
              ? {
                  resumeCheckpoint: {
                    revision: 0,
                    savedAt: earlier.savedAt,
                    currentUrl: earlier.currentUrl,
                    lastStableUrl: earlier.currentUrl,
                    stepCount: earlier.stepCount,
                    collectedJobs: [],
                    collectedEarlier: earlier.collected,
                    visitedUrls: earlier.visitedUrls,
                    remainingWork,
                    deferredWork: earlier.deferredWork,
                    priorCoverage: traceSafe(
                      priorCoverage,
                    ) as typeof priorCoverage,
                    unreadPages: earlier.unreadPages,
                    phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
                  },
                }
              : {}),
            onCheckpoint: async (checkpoint) => {
              const changed = checkpoint.collectedJobs.filter(
                (job) =>
                  !job.searchRejection &&
                  accepted.get(job.canonicalUrl) !== job,
              );
              if (changed.length) {
                input.message(
                  `Collected ${checkpoint.collectedJobs.length} listing cards; remaining batches are still being checked.`,
                );
                await input.onCards?.(toCards(changed, activeOpeningsFallback));
                for (const job of changed) accepted.set(job.canonicalUrl, job);
              }
              // A later detail can recover a rejected card. Publish its
              // final decision with the inventory rather than leasing its URL here.
              const at = /^https?:/iu.test(checkpoint.currentUrl)
                ? checkpoint.currentUrl
                : checkpoint.lastStableUrl;
              latest = {
                ...latest,
                currentUrl: /^https?:/iu.test(at) ? at : latest.currentUrl,
                visitedUrls: checkpoint.visitedUrls.length
                  ? checkpoint.visitedUrls
                  : latest.visitedUrls,
                collected: (earlier?.collected ?? 0) + accepted.size,
                stepCount: checkpoint.stepCount,
                ...(checkpoint.remainingWork
                  ? { remainingWork: checkpoint.remainingWork }
                  : {}),
                ...(checkpoint.deferredWork
                  ? { deferredWork: checkpoint.deferredWork }
                  : {}),
                ...(checkpoint.unreadPages
                  ? { unreadPages: checkpoint.unreadPages }
                  : {}),
              };
              progress(latest);
            },
            dedicatedPage: true,
            retainAllFound: true,
            userProfile: context.profile,
            searchPreferences: fitWireContext(context).goals,
            startingUrls: [
              ...new Set([...(resumeUrl ? [resumeUrl] : []), startUrl]),
            ],
            navigationHostnames: [
              ...new Set([
                new URL(target.startingUrl).hostname,
                ...(portalUrl ? [new URL(portalUrl).hostname] : []),
                ...(resumeUrl ? [new URL(resumeUrl).hostname] : []),
              ]),
            ],
            siteLabel: target.label,
            siteInstructions: guidance,
            searchRequest: {
              intent: settings.note,
              breadth: "wide",
              depth: settings.depth,
              postedWithin: settings.postedWithin,
              freshness: settings.postedWithin === "any" ? "any" : "recent",
              sourceIds: [target.id],
            },
            targetJobCount: Number.MAX_SAFE_INTEGER,
            maxSteps: Number.MAX_SAFE_INTEGER,
            signal,
            onProgress: (progress) => {
              if (progress.message) input.message(progress.message);
            },
            aiClient: deps.aiClient,
          },
        );
        const cards = toCards(result.jobs, activeOpeningsFallback);
        const complete = result.agentMetadata
          ? result.agentMetadata.phaseCompletionMode === "structured_finish" &&
            result.agentMetadata.incomplete === false
          : result.inventoryCompleteness === "complete";
        const accessReason = result.agentMetadata?.accessBlockerReason;
        const phaseMode = result.agentMetadata?.phaseCompletionMode;
        const hasParkedTab = Boolean(
          result.agentMetadata?.parkedTab?.tabId?.trim(),
        );
        blockedBy =
          accessReason === "auth_required"
            ? "sign_in"
            : accessReason === "site_protection"
              ? "security_check"
              : undefined;
        parkedSecurityCheck =
          blockedBy === "security_check" &&
          !complete &&
          hasParkedTab &&
          (phaseMode == null || phaseMode === "blocked_site_protection");
        const needsYou = blockedBy === "sign_in" || parkedSecurityCheck;
        // A reported partial finish has more work for Keep reading. Only
        // errors and interruptions belong to the failed-attempt retry queue.
        const reportedFinish =
          phaseMode === "structured_finish" &&
          result.agentMetadata?.phaseCompletionReason;
        const inventory = {
          cards,
          pagesRead: result.agentMetadata?.pagesCovered ?? 0,
          complete,
          needsYou,
          ...(blockedBy ? { blockedBy } : {}),
          notes: [
            ...(result.agentMetadata?.phaseCompletionReason
              ? [result.agentMetadata.phaseCompletionReason]
              : []),
            ...(result.warning ? [result.warning] : []),
          ],
          ...(resumed ? { resumed: true } : {}),
          ...(result.agentMetadata?.outsideWindowCount !== undefined
            ? { outsideWindowCount: result.agentMetadata.outsideWindowCount }
            : {}),
          ...(result.agentMetadata?.stoppedAtBoundary
            ? { stoppedAtBoundary: true }
            : {}),
          ...(activeOpeningsFallback ? { listsOnlyActiveOpenings: true } : {}),
          ...(!cards.length &&
          complete &&
          !needsYou &&
          !blockedBy &&
          phaseMode === "structured_finish" &&
          (result.agentMetadata?.pagesCovered ?? 0) > 0
            ? { emptyConfirmed: true }
            : {}),
          ...(!complete && !reportedFinish && !needsYou && !blockedBy
            ? { cutShort: true }
            : {}),
        };
        if (input.navigation) {
          signal.throwIfAborted();
          await input.onCards?.(cards);
          progress({
            ...latest,
            collected: Math.max(
              latest.collected,
              (earlier?.collected ?? 0) + cards.length,
            ),
            outcome: {
              complete: inventory.complete && !inventory.needsYou,
              pagesRead: inventory.pagesRead,
              notes: traceSafe(inventory.notes) as string[],
            },
          });
        }
        return inventory;
      };
      const screenGoals = roleScreenGoalsFor(context, settings);
      const screenGoalsKey = roleGoalsKey(screenGoals);
      const postedWithinDays = postedWithinDaysOf(settings.postedWithin);
      const postedWithinCutoffMs =
        postedWithinDays !== null
          ? Date.now() - postedWithinDays * MS_PER_DAY
          : null;
      let lastUndatedScreened = 0;
      let lastUndatedRelated = 0;
      let consecutiveZeroNewRelatedChecks = 0;
      const decideUndatedPagination =
        settings.depth === "quick" || postedWithinDays !== null
          ? async (
              step: Parameters<
                NonNullable<
                  Parameters<typeof collectSource>[0]["decideUndatedPagination"]
                >
              >[0],
            ) => {
              let screeningYield:
                | Parameters<
                    typeof decideUndatedPaginationContinuation
                  >[0]["screeningYield"]
                | undefined;
              const liveProgress = input.screeningProgress?.();
              if (liveProgress && liveProgress.screened > 0) {
                const newlyScreened = Math.max(
                  0,
                  liveProgress.screened - lastUndatedScreened,
                );
                const netNewRelated = Math.max(
                  0,
                  liveProgress.related - lastUndatedRelated,
                );
                if (newlyScreened > 0) {
                  consecutiveZeroNewRelatedChecks =
                    netNewRelated === 0
                      ? consecutiveZeroNewRelatedChecks + 1
                      : 0;
                }
                lastUndatedScreened = liveProgress.screened;
                lastUndatedRelated = liveProgress.related;
                screeningYield = {
                  screened: liveProgress.screened,
                  newlyScreenedSinceLastCheck: newlyScreened,
                  related: liveProgress.related,
                  unrelated: liveProgress.unrelated,
                  seen: liveProgress.seen,
                  netNewRelatedSinceLastCheck: netNewRelated,
                  consecutiveZeroNewRelatedChecks,
                };
              }
              try {
                return await withTraceScope(
                  { sourceId: target.id, sourceUrl: target.startingUrl },
                  () =>
                    decideUndatedPaginationContinuation({
                      client,
                      conversationKey: modelConversationKeys.listingScreening(
                        context.profile,
                      ),
                      onUsage,
                      signal,
                      source: { label: target.label, url: target.startingUrl },
                      depth: settings.depth,
                      postedWithinDays,
                      goals: screenGoals,
                      ...(screeningYield ? { screeningYield } : {}),
                      ...step,
                    }),
                );
              } catch (error) {
                signal.throwIfAborted();
                if (
                  getRejectedModelRequest(error) ||
                  getAiProviderAccessFailure(error)
                ) {
                  throw error;
                }
                return null;
              }
            }
          : undefined;
      const collectInput: Parameters<typeof collectSource>[0] = {
        browserAccessAuthorized,
        source: { id: target.id, label: target.label, url: target.startingUrl },
        lane: input.lane,
        ...(input.indexPages ? { indexPages: input.indexPages } : {}),
        ...(input.skipReadIndexPages ? { skipReadIndexPages: true } : {}),
        ...(input.pageLog ? { pageLog: input.pageLog } : {}),
        ...(postedWithinCutoffMs !== null
          ? { postedWithinCutoffMs, postedWithinDays }
          : {}),
        depth: settings.depth,
        knownUrls: (urls) => input.knownUrls(urls),
        ...(input.seenUrls
          ? {
              seenUrls: (cards: readonly ListingCard[]) =>
                input.seenUrls?.(
                  cards.map((card) => ({
                    url: card.url,
                    cardFingerprint: cardScreeningFingerprint(card),
                  })),
                  screenGoalsKey,
                ) ?? [],
            }
          : {}),
        selectDirectories: (directories) =>
          withTraceScope(
            { sourceId: target.id, sourceUrl: target.startingUrl },
            () =>
              selectRelevantDirectories({
                ...modelContext(),
                client,
                conversationKey: modelConversationKeys.listingScreening(
                  context.profile,
                ),
                onUsage,
                signal,
                goals: screenGoals,
                directories,
              }),
          ),
        ...(decideUndatedPagination ? { decideUndatedPagination } : {}),
        readPage:
          input.lane === "http"
            ? readPage
            : (url, options) =>
                readPage(url, {
                  ...options,
                  rendered: true,
                }),
        signal,
        onPage: async (cards) => {
          input.message(`Read ${cards.length} listing cards from this page.`);
          await input.onCards?.(cards);
        },
        ...(input.lane === "browser" ? { navigateFallback } : {}),
      };
      const inventory = await withModelUsageContext(
        {
          siteId: parseUsageSiteId(target.id),
          jobId: null,
          applicationId: null,
        },
        () =>
          input.lane === "browser" && input.navigation?.read(target.startingUrl)
            ? navigateFallback()
            : collectSource(collectInput),
      );
      if (!blockedBy) return inventory;
      // Only a parked interactive site-protection handoff opens a personal
      // verification ticket; unparked security checks stay in the search result.
      if (blockedBy === "security_check") {
        return {
          ...inventory,
          blockedBy,
          needsYou: parkedSecurityCheck,
          notes: inventory.notes.length
            ? inventory.notes
            : ["A browser security check blocked the search."],
        };
      }
      return { ...inventory, blockedBy };
    },
    screenCards: (input) => {
      const goals = roleScreenGoalsFor(input.context, input.settings);
      const key = roleGoalsKey(goals);
      let cache = decisions.get(key);
      if (!cache) {
        cache = new Map();
        decisions.set(key, cache);
        if (decisions.size > 8)
          decisions.delete(decisions.keys().next().value!);
      }
      const startedAt = Date.now();
      const uniqueSourceIds = [
        ...new Set(input.cards.map((card) => card.sourceId)),
      ];
      const singleSiteId =
        uniqueSourceIds.length === 1
          ? parseUsageSiteId(uniqueSourceIds[0])
          : null;
      return withModelUsageContext(
        { siteId: singleSiteId, jobId: null, applicationId: null },
        () =>
          withTraceScope(
            {
              sourceId: undefined,
              sourceUrl: undefined,
              sourceIds: uniqueSourceIds,
            },
            () =>
              screenCards({
                ...modelContext(),
                conversationKey: modelConversationKeys.listingScreening(
                  input.context.profile,
                ),
                decisions: cache,
                client,
                onUsage,
                cards: input.cards,
                signal: input.signal,
                goals,
                lookupKnownUrls: (urls) =>
                  Promise.resolve(input.knownUrls(urls)),
                refreshUrls: input.refreshUrls ?? [],
                lookupSeenCards: (cards, key) =>
                  Promise.resolve(input.seenCards(cards, key)),
                readPage,
                ...(input.onRelated ? { onRelated: input.onRelated } : {}),
                ...(input.onSeen ? { onSeen: input.onSeen } : {}),
              }),
          ),
      ).finally(() =>
        timing("screen", startedAt, {
          count: input.cards.length,
          source: input.cards[0]?.sourceId ?? "",
        }),
      );
    },
    async readListings(input) {
      const { onRead, ...request } = input;
      const batchSourceIds = [
        ...new Set(input.cards.map((card) => card.sourceId)),
      ];
      const batchSiteId =
        batchSourceIds.length === 1
          ? parseUsageSiteId(batchSourceIds[0])
          : null;
      if (input.lane !== "browser" || !input.context) {
        if (!onRead)
          return followBoardApplyLinks(
            await withModelUsageContext(
              { siteId: batchSiteId, jobId: null, applicationId: null },
              () =>
                withTraceScope(
                  {
                    sourceId: undefined,
                    sourceUrl: undefined,
                    sourceIds: batchSourceIds,
                  },
                  () =>
                    readListings({
                      client,
                      conversationKey:
                        modelConversationKeys.listingPageReading(),
                      onUsage,
                      ...request,
                      readPage,
                      ...modelContext(),
                    }),
                ),
            ),
            readPage,
            input.signal,
          );
        // Each finished group is handed over with its apply links followed,
        // before the other groups end.
        const all: ReadListingResult = { jobs: [], failures: [] };
        await withModelUsageContext(
          { siteId: batchSiteId, jobId: null, applicationId: null },
          () =>
            withTraceScope(
              {
                sourceId: undefined,
                sourceUrl: undefined,
                sourceIds: batchSourceIds,
              },
              () =>
                readListings({
                  client,
                  conversationKey: modelConversationKeys.listingPageReading(),
                  onUsage,
                  ...request,
                  readPage,
                  ...modelContext(),
                  onRead: async (cards, part) => {
                    const followed = await followBoardApplyLinks(
                      part,
                      readPage,
                      input.signal,
                    );
                    all.jobs.push(...followed.jobs);
                    all.failures.push(...followed.failures);
                    if (followed.indexes?.length)
                      (all.indexes ??= []).push(...followed.indexes);
                    if (followed.closed?.length)
                      (all.closed ??= []).push(...followed.closed);
                    await onRead(cards, followed);
                  },
                }),
            ),
        );
        return all;
      }
      const context = input.context;
      const result: ReadListingResult = { jobs: [], failures: [] };
      const keep = async (
        cards: readonly ListingCard[],
        part: ReadListingResult,
      ) => {
        const kept = onRead
          ? await followBoardApplyLinks(part, readPage, input.signal)
          : part;
        result.jobs.push(...kept.jobs);
        result.failures.push(...kept.failures);
        if (kept.indexes?.length) (result.indexes ??= []).push(...kept.indexes);
        if (kept.closed?.length) (result.closed ??= []).push(...kept.closed);
        await onRead?.(cards, kept);
      };
      // Group contiguous same-source cards into bounded passive browser chunks
      // (lead chunk of 2 establishes shared site chrome on call 0 without a
      // cold seed call and streams quickly; subsequent chunks of up to 4
      // amortize page_read prefix/reasoning tokens and deliver full fit batches).
      // Per-host rendered reads are already serialized by `browser` host queue.
      const passiveChunks: ListingCard[][] = [];
      if (deps.browserRuntime.readRenderedPage) {
        let index = 0;
        while (index < input.cards.length) {
          const sourceId = input.cards[index]!.sourceId;
          let runEnd = index + 1;
          while (
            runEnd < input.cards.length &&
            input.cards[runEnd]!.sourceId === sourceId
          ) {
            runEnd += 1;
          }
          let cursor = index;
          let firstInRun = true;
          while (cursor < runEnd) {
            const size = firstInRun ? 2 : 4;
            passiveChunks.push(
              input.cards.slice(cursor, Math.min(runEnd, cursor + size)),
            );
            cursor += size;
            firstInRun = false;
          }
          index = runEnd;
        }
      } else {
        for (const card of input.cards) passiveChunks.push([card]);
      }
      for (const chunk of passiveChunks) {
        input.signal.throwIfAborted();
        const chunkSourceId = chunk[0]!.sourceId;
        const chunkSiteId = parseUsageSiteId(chunkSourceId);
        const passiveTraceScope = {
          sourceId: chunkSourceId,
          sourceUrl: undefined,
          listingUrl: chunk.length === 1 ? chunk[0]!.url : undefined,
        };
        const passive = deps.browserRuntime.readRenderedPage
          ? await withModelUsageContext(
              { siteId: chunkSiteId, jobId: null, applicationId: null },
              () =>
                withTraceScope(passiveTraceScope, () =>
                  readListings({
                    client,
                    conversationKey: modelConversationKeys.listingPageReading(),
                    ...modelContext(),
                    cards: chunk,
                    lane: "browser",
                    continueInBrowser: true,
                    signal: input.signal,
                    readPage,
                    onUsage,
                  }),
                ),
            )
          : null;
        const escalatingUrls =
          passive && deps.browserRuntime.runAgentDiscovery
            ? new Set(
                passive.failures
                  .filter((failure) => failure.requiresBrowser)
                  .map((failure) => failure.url),
              )
            : new Set<string>();
        const settledCards = passive
          ? chunk.filter((card) => !escalatingUrls.has(card.url))
          : [];
        const escalatingCards = passive
          ? chunk.filter((card) => escalatingUrls.has(card.url))
          : chunk;
        if (passive && settledCards.length > 0) {
          const settledResult: ReadListingResult =
            escalatingCards.length === 0
              ? passive
              : {
                  jobs: passive.jobs,
                  failures: passive.failures.filter(
                    (failure) => !escalatingUrls.has(failure.url),
                  ),
                  ...(passive.indexes?.length
                    ? { indexes: passive.indexes }
                    : {}),
                  ...(passive.closed?.length ? { closed: passive.closed } : {}),
                };
          await keep(settledCards, settledResult);
        }
        for (const card of escalatingCards) {
          input.signal.throwIfAborted();
          // One listing's complete result, handed over when onRead is given.
          const own: ReadListingResult = { jobs: [], failures: [] };
          const traceScope = {
            sourceId: card.sourceId,
            sourceUrl: undefined,
            listingUrl: card.url,
          };
          const cardSiteId = parseUsageSiteId(card.sourceId);
          try {
            const discovery = await withModelUsageContext(
              { siteId: cardSiteId, jobId: null, applicationId: null },
              () =>
                withTraceScope(traceScope, () =>
                  readListingInBrowser(
                    {
                      browserRuntime: deps.browserRuntime,
                      aiClient: deps.aiClient,
                    },
                    {
                      listing: {
                        url: card.url,
                        title: card.title,
                        text: card.text,
                      },
                      sourceId: card.sourceId,
                      sourceLabel: card.sourceLabel,
                      ...(passive ? { afterRenderedRead: true } : {}),
                      context,
                      signal: input.signal,
                    },
                  ),
                ),
            );
            const indexUrl = discovery.agentMetadata?.listingIndexUrl;
            if (indexUrl)
              (own.indexes ??= []).push({ requestedUrl: card.url, indexUrl });
            const discoveredJobs = indexUrl ? [] : discovery.jobs;
            const requestedJob =
              discoveredJobs.find(
                (job) => job.requestedListingMatch?.same === true,
              ) ??
              discoveredJobs.find(
                (job) =>
                  job.canonicalUrl === card.url &&
                  job.requestedListingMatch?.same !== false,
              ) ??
              (() => {
                const enriched = discoveredJobs.filter(
                  (job) =>
                    job.listingDetailFetch?.outcome === "enriched" &&
                    job.requestedListingMatch?.same !== false,
                );
                return enriched.length === 1 ? enriched[0] : undefined;
              })() ??
              (discoveredJobs.length === 1 &&
              discoveredJobs[0]?.requestedListingMatch?.same !== false
                ? discoveredJobs[0]
                : undefined);
            for (const job of discoveredJobs) {
              const isRequested = job === requestedJob;
              const postingDateEvidence = postingDateEvidenceOf(job);
              const fullListingRead =
                job.listingDetailFetch?.outcome === "enriched";
              own.jobs.push({
                ...(isRequested && card.evidenceFingerprint
                  ? {
                      listingCardEvidence: {
                        url: card.url,
                        sourceId: card.sourceId,
                        fingerprint: card.evidenceFingerprint,
                      },
                    }
                  : {}),
                ...(isRequested && job.canonicalUrl !== card.url
                  ? { alternateUrls: [card.url] }
                  : {}),
                title: job.title,
                company: job.company,
                location: job.location,
                workModes: job.workMode,
                // The model gets the requested identity and the landed page;
                // its canonical URL can resolve an observed login redirect.
                url: job.canonicalUrl,
                applyUrl: job.applicationUrl ?? null,
                sourceId: card.sourceId,
                sourceLabel: card.sourceLabel,
                sourceJobId: job.sourceJobId ?? null,
                postedAt:
                  job.postedAt ??
                  (isRequested
                    ? (card.providerFacts?.postedAt ?? card.postedAt)
                    : null) ??
                  null,
                description: job.description,
                // An index the agent walked yields cards, not read postings.
                facts: {
                  ...listingFactsFromPosting(job, fullListingRead),
                  ...(isRequested
                    ? listingCardFacts(
                        { ...card, ...cardDateFields(job) },
                        job.description,
                        fullListingRead,
                        { detailDate: postingDateEvidence?.detail },
                      )
                    : { postingDateEvidence }),
                },
                summary: job.summary,
                seniority: job.seniority ?? null,
                employmentType: job.employmentType ?? null,
                salaryText: job.salaryText ?? null,
                salaryMin: job.normalizedCompensation.minAmount ?? null,
                salaryMax: job.normalizedCompensation.maxAmount ?? null,
                salaryCurrency: job.normalizedCompensation.currency ?? null,
                ...(job.searchRejection?.category === "closed"
                  ? { hiddenReason: `Closed: ${job.searchRejection.reason}` }
                  : {}),
              });
            }
            // Keep sibling postings, but only the requested vacancy can
            // settle its own queue entry. A saved preview stays retryable.
            const requestedListingRead =
              requestedJob?.listingDetailFetch?.outcome === "enriched" ||
              requestedJob?.searchRejection?.category === "closed";
            const accessReason = discovery.agentMetadata?.accessBlockerReason;
            if (
              !indexUrl &&
              !requestedListingRead &&
              (!requestedJob || accessReason)
            )
              own.failures.push({
                url: card.url,
                reason:
                  discovery.warning ??
                  (accessReason === "site_protection"
                    ? "A browser security check blocked this vacancy."
                    : "The browser agent did not finish reading this vacancy."),
                ...(accessReason === "auth_required"
                  ? { needsYou: true, blockedBy: "sign_in" as const }
                  : accessReason === "manual_step_required"
                    ? { needsYou: true }
                    : {}),
              });
          } catch (error) {
            input.signal.throwIfAborted();
            if (
              getRejectedModelRequest(error) ||
              getAiProviderAccessFailure(error)
            )
              throw error;
            own.failures.push({
              url: card.url,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
          await keep([card], own);
        }
      }
      return onRead
        ? result
        : followBoardApplyLinks(result, readPage, input.signal);
    },
    fitJobs: (input) => {
      const fitSourceIds = [
        ...new Set(
          input.jobs.flatMap((job) =>
            job.sightings.map((sighting) => sighting.sourceId),
          ),
        ),
      ];
      const fitSiteId =
        fitSourceIds.length === 1 ? parseUsageSiteId(fitSourceIds[0]) : null;
      const fitJobId =
        input.jobs.length === 1 ? (input.jobs[0]?.id ?? null) : null;
      return withModelUsageContext(
        { siteId: fitSiteId, jobId: fitJobId, applicationId: null },
        () =>
          withTraceScope(
            {
              sourceId: undefined,
              sourceUrl: undefined,
              listingUrl: undefined,
              sourceIds: fitSourceIds,
              jobIds: input.jobs.map((job) => job.id),
            },
            () =>
              fitJobs({
                ...modelContext(),
                client,
                conversationKey: modelConversationKeys.fitJudging(
                  input.context.profile,
                ),
                ...input,
                onUsage: (usage, stage) => {
                  onUsage(usage, stage);
                  input.onUsage?.(usage);
                },
                ...fitWireContext(input.context),
              }),
          ),
      );
    },
    wakeBrowserQueue() {
      browser.wake();
    },
  };
}
