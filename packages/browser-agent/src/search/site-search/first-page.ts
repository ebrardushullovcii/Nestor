import { traceSafe } from "@nestor/core/run-trace";
import {
  JobPostingSchema,
  SourceDebugPhaseEvidenceSchema,
  type JobPosting,
} from "@nestor/contracts";
import type { LLMClient } from "../../agent/contracts";
import type {
  AgentConfig,
  AgentResult,
  AgentNavigationPolicy,
} from "../../agent/types";
import { collectRenderedInventory } from "./rendered-inventory";
import { buildRoleScreenWorkPlaces } from "../screen/listing-screening";
import { decideUndatedPaginationContinuation } from "../paging/undated-pages";
import { MS_PER_DAY } from "../shared/observed-dates";
import type { JobSearchAgentInput } from "./search-run";
import { listsOnlyActiveOpeningsForUrl } from "../feeds/public-boards";
import type { ApplyPageHands } from "../../page/page-types";
import { jobKey } from "../shared/known-postings";

export function configuredRecencyWindowDays(
  config: AgentConfig,
): number | null {
  const postedWithin = config.promptContext.searchRequest?.postedWithin;
  if (postedWithin === "week") return 7;
  if (postedWithin === "month") return 30;
  return null;
}

/** Asks the model whether to keep paging when the cards show no dates. */
function undatedPageDecision(
  input: JobSearchAgentInput,
  given: {
    config: AgentConfig;
    now: () => Date;
    llmClient: LLMClient;
    siteLabel: string;
  },
) {
  const { config, now, llmClient, siteLabel } = given;
  // A mechanical read that fails (an ad frame detaching mid-read, a page
  // changing under the reader) is our failure, not the source's end: the
  // model observes the page itself next, and is told if that read fails.
  const windowDays = configuredRecencyWindowDays(config);
  const postedWithinCutoffMs =
    windowDays !== null ? now().getTime() - windowDays * MS_PER_DAY : null;
  const searchDepth = config.promptContext.searchRequest?.depth;
  const decideUndatedPagination =
    searchDepth === "quick" || windowDays !== null
      ? (
          step: Parameters<
            NonNullable<
              Parameters<
                typeof collectRenderedInventory
              >[0]["decideUndatedPagination"]
            >
          >[0],
        ) =>
          decideUndatedPaginationContinuation({
            client: llmClient,
            ...(input.signal ? { signal: input.signal } : {}),
            source: {
              label: siteLabel,
              url:
                config.startingUrls[0] ?? input.page?.url() ?? step.currentUrl,
            },
            depth: searchDepth ?? "quick",
            postedWithinDays: windowDays,
            goals: {
              targetRoles: config.searchPreferences.targetRoles,
              relatedRoles: config.searchPreferences.jobFamilies ?? [],
              strategy:
                searchDepth === "thorough" ? "wide_net" : "related_roles",
              request: config.promptContext.searchRequest?.intent ?? "",
              workPlaces: buildRoleScreenWorkPlaces({
                profile: config.userProfile,
                searchPreferences: {
                  locations: config.searchPreferences.locations,
                  workModes: config.searchPreferences.workModes ?? [],
                  excludedLocations:
                    config.searchPreferences.excludedLocations ?? [],
                },
                remoteCountsAsAnyLocation:
                  config.searchPreferences.remoteCountsAsAnyLocation ?? true,
                ...(config.countryOptionFallbacks?.length
                  ? { countryOptionFallbacks: config.countryOptionFallbacks }
                  : {}),
                ...(config.savedAnswers?.length
                  ? { savedAnswers: config.savedAnswers }
                  : {}),
              }),
            },
            ...step,
          })
      : undefined;
  return {
    windowDays,
    postedWithinCutoffMs,
    searchDepth,
    decideUndatedPagination,
  };
}

/** Reads the site's own list without the model when that is enough to start from. */
export async function readFirstPage(
  input: JobSearchAgentInput,
  given: {
    config: AgentConfig;
    isSourceCheck: boolean;
    now: () => Date;
    llmClient: LLMClient;
    siteLabel: string;
    hands: ApplyPageHands;
  },
) {
  const { config, isSourceCheck, now, llmClient, siteLabel, hands } = given;
  const mechanicallyCollected: JobPosting[] = [];
  const pendingMechanical = new Set<string>();
  const collectionNotes: string[] = [];
  let renderedPages: string[] = [];
  let remainingWork = config.resumeCheckpoint?.remainingWork ?? [];
  if (
    config.inventoryOnly &&
    (input.page || input.readRenderedDocument) &&
    !isSourceCheck &&
    !config.resumeCheckpoint?.priorCoverage &&
    !config.resumeCheckpoint?.deferredWork?.length &&
    !config.resumeCheckpoint?.remainingWork?.length &&
    !config.resumeCheckpoint?.unreadPages?.length
  ) {
    const postings = new Map<string, JobPosting>();
    const safeAddresses = new Map<string, boolean>();
    const safeAddress = (url: string) => {
      if (!safeAddresses.has(url))
        safeAddresses.set(url, traceSafe(url) === url);
      return safeAddresses.get(url);
    };
    const {
      windowDays,
      postedWithinCutoffMs,
      searchDepth,
      decideUndatedPagination,
    } = undatedPageDecision(input, { config, now, llmClient, siteLabel });
    let latestRenderedUrl = input.page?.url() ?? "";
    const readRenderedDocument = input.readRenderedDocument
      ? async () => {
          const doc = await input.readRenderedDocument!();
          latestRenderedUrl = doc.url;
          return doc;
        }
      : undefined;
    const listsOnlyActiveOpenings =
      (config.startingUrls[0]
        ? listsOnlyActiveOpeningsForUrl(config.startingUrls[0])
        : false) ||
      (input.page ? listsOnlyActiveOpeningsForUrl(input.page.url()) : false);
    const inventory = await collectRenderedInventory({
      ...(input.page ? { page: input.page } : {}),
      ...(readRenderedDocument ? { readDocument: readRenderedDocument } : {}),
      hands,
      source: { id: config.source, label: siteLabel },
      ...(input.signal ? { signal: input.signal } : {}),
      ...(postedWithinCutoffMs !== null
        ? { postedWithinCutoffMs, postedWithinDays: windowDays }
        : {}),
      ...(searchDepth ? { depth: searchDepth } : {}),
      ...(listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
      ...(config.lookupKnownUrls
        ? { lookupKnownUrls: config.lookupKnownUrls }
        : {}),
      ...(decideUndatedPagination ? { decideUndatedPagination } : {}),
      allowUrl: (url) => isAllowedUrl(url, config.navigationPolicy).valid,
      onPage: async (cards, { visitedUrls, pendingUrls, finished }) => {
        renderedPages = visitedUrls.filter(safeAddress);
        remainingWork = pendingUrls.filter(safeAddress);
        for (const card of cards) {
          const posting = JobPostingSchema.parse({
            source: config.source,
            sourceJobId: card.sourceJobId ?? card.url,
            canonicalUrl: card.url,
            title: card.title,
            company: card.companyHint || "Company not stated on card",
            location: card.locationHint || "Location not stated on card",
            description: card.text,
            workMode: [],
            applyPath: "unknown",
            easyApplyEligible: false,
            salaryText: null,
            discoveredAt: card.postedAtObservedAt ?? now().toISOString(),
            postedAtText: card.postedAtText ?? null,
            ...(card.postedAt ? { postedAt: card.postedAt } : {}),
            detailQuality: "card_only",
            ...(card.closed
              ? {
                  searchRejection: {
                    category: "closed",
                    reason: "Closed vacancy card.",
                  },
                }
              : {}),
          });
          const key = jobKey(posting);
          if (!postings.has(key)) pendingMechanical.add(key);
          postings.set(key, posting);
        }
        // Leave incomplete batches available to the navigation model before
        // any of their addresses can enter the detail-read queue.
        if (!finished) return;
        pendingMechanical.clear();
        const address = input.page
          ? input.page.url()
          : latestRenderedUrl || (renderedPages.at(-1) ?? "");
        const currentUrl = safeAddress(address)
          ? address
          : (renderedPages.at(-1) ?? "");
        await config.onCheckpoint?.({
          revision: postings.size,
          savedAt: now().toISOString(),
          currentUrl,
          lastStableUrl: currentUrl,
          stepCount: 0,
          collectedJobs: [...postings.values()],
          visitedUrls: renderedPages,
          remainingWork,
          phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
        });
      },
    }).catch((error: unknown) => {
      if (input.signal?.aborted) throw error;
      collectionNotes.push(
        `The first page read stopped on a page error and the browser agent carried on: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    if (inventory?.complete)
      return {
        stop: {
          jobs: [...postings.values()],
          steps: 0,
          pagesCovered: inventory.pagesRead,
          ...(inventory.outsideWindowCount !== undefined
            ? { outsideWindowCount: inventory.outsideWindowCount }
            : {}),
          ...(inventory.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
          incomplete: !inventory.complete,
          warning: inventory.notes.join(" "),
          // Positive mechanical coverage, not just a model's finish statement.
          phaseCompletionMode: inventory.complete
            ? "structured_finish"
            : "interrupted",
          phaseCompletionReason: inventory.notes.join(" "),
          transcriptMessageCount: 0,
          reviewTranscript: [],
          compactionState: null,
        } satisfies AgentResult,
      };
    mechanicallyCollected.push(...postings.values());
    if (inventory) collectionNotes.push(...inventory.notes);
  }
  return {
    stop: null,
    mechanicallyCollected,
    pendingMechanical,
    collectionNotes,
    renderedPages,
    remainingWork,
  };
}

type AllowedUrlResult = { valid: true } | { valid: false; error: string };

function isAllowedUrl(
  url: string,
  policy: AgentNavigationPolicy,
): AllowedUrlResult {
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return {
        valid: false,
        error: `Invalid URL scheme: ${parsedUrl.protocol}`,
      };
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    const isAllowed = policy.allowedHostnames.some((allowedHostname) => {
      const normalizedAllowedHostname = allowedHostname.toLowerCase();
      return (
        hostname === normalizedAllowedHostname ||
        (policy.allowSubdomains === true &&
          hostname.endsWith(`.${normalizedAllowedHostname}`))
      );
    });

    if (!isAllowed) {
      return {
        valid: false,
        error: `Navigation to ${hostname} is not allowed. Stay within ${policy.allowedHostnames.join(", ")}.`,
      };
    }

    return { valid: true };
  } catch {
    return { valid: false, error: "Invalid URL format" };
  }
}
