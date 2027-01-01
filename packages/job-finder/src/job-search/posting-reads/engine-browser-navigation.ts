import { traceSafe } from "@nestor/core/run-trace";
import { fitWireContext } from "../fit-queue/fit-input";
import { listsOnlyActiveOpeningsForUrl } from "@nestor/browser-agent";
import { type BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  type JobDiscoveryTarget,
  type ListingCard,
  type SourceInventory,
} from "@nestor/contracts";
import { type JobSearchContext } from "../run/search-context";
import { createKnownUrlLookupWithDetails } from "../known-postings/known-postings";
import { type JobSearchEngine } from "../discovery/engine-contract";
import { toInventoryCards } from "../inventory/engine-inventory-cards";
import {
  navigationResume,
  resumeCheckpoint,
  navigationPublisher,
} from "./engine-navigation-progress";
import { type ListingSearchEngineDeps } from "../discovery/engine-dependencies";

type CollectionInput = Parameters<JobSearchEngine["collectSource"]>[0];
type AgentResult = Awaited<
  ReturnType<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>
>;

export interface NavigationBlocker {
  blockedBy: SourceInventory["blockedBy"];
  parkedSecurityCheck: boolean;
}

export function bindBrowserNavigation(
  input: CollectionInput,
  deps: ListingSearchEngineDeps,
  guidance: string[],
  blocker: NavigationBlocker,
) {
  const { target, signal, settings, context } = input;
  return async (portalUrl?: string): Promise<SourceInventory> => {
    if (!deps.browserRuntime.runAgentDiscovery)
      return {
        cards: [],
        pagesRead: 0,
        complete: false,
        notes: ["This site needs browser navigation, which is unavailable."],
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
    const resume = navigationResume(earlier, startUrl);
    const { resumeUrl, resumed } = resume;
    const lookupKnownUrls = navigationKnownUrls(input, resumed);
    const { onCheckpoint, progress } = navigationPublisher(
      input,
      earlier,
      resume,
      activeOpeningsFallback,
    );
    // The runner bounds source navigation in its browser queue.
    // Do not also hold the detail-reader queue: a checkpoint can
    // wait for screening that needs a rendered detail of its own.
    const result = await deps.browserRuntime.runAgentDiscovery("target_site", {
      ...navigationPermissions(context),
      inventoryOnly: true,
      ...(portalUrl ? { afterRenderedRead: true } : {}),
      ...(lookupKnownUrls ? { lookupKnownUrls } : {}),
      ...(earlier
        ? { resumeCheckpoint: resumeCheckpoint(earlier, resume) }
        : {}),
      onCheckpoint,
      dedicatedPage: true,
      retainAllFound: true,
      userProfile: context.profile,
      searchPreferences: fitWireContext(context).goals,
      ...navigationAddresses(target, startUrl, portalUrl, resumeUrl),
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
      signal,
      onProgress: (progress) => {
        if (progress.message) input.message(progress.message);
      },
      aiClient: deps.aiClient,
    });
    const inventory = navigationInventory(result, {
      target,
      activeOpeningsFallback,
      resumed,
      blocker,
    });
    const { cards } = inventory;
    if (input.navigation) {
      signal.throwIfAborted();
      await input.onCards?.(cards);
      progress({
        ...resume.latest,
        collected: Math.max(
          resume.latest.collected,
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
}

function navigationPermissions(context: JobSearchContext) {
  return {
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
  };
}

function navigationInventory(
  result: AgentResult,
  {
    target,
    activeOpeningsFallback,
    resumed,
    blocker,
  }: {
    target: JobDiscoveryTarget;
    activeOpeningsFallback: boolean;
    resumed: boolean | null;
    blocker: NavigationBlocker;
  },
): SourceInventory {
  const cards = toInventoryCards(target, result.jobs, activeOpeningsFallback);
  const complete = completedNavigation(result);
  const accessReason = result.agentMetadata?.accessBlockerReason;
  const phaseMode = result.agentMetadata?.phaseCompletionMode;
  const hasParkedTab = Boolean(result.agentMetadata?.parkedTab?.tabId?.trim());
  const blockedBy = (blocker.blockedBy =
    accessReason === "auth_required"
      ? "sign_in"
      : accessReason === "site_protection"
        ? "security_check"
        : undefined);
  const parkedSecurityCheck = (blocker.parkedSecurityCheck =
    blockedBy === "security_check" &&
    !complete &&
    hasParkedTab &&
    (phaseMode == null || phaseMode === "blocked_site_protection"));
  const needsYou = blockedBy === "sign_in" || parkedSecurityCheck;
  // A reported partial finish has more work for Keep reading. Only
  // errors and interruptions belong to the failed-attempt retry queue.
  const reportedFinish =
    phaseMode === "structured_finish" &&
    result.agentMetadata?.phaseCompletionReason;
  const inventory: SourceInventory = {
    cards,
    pagesRead: result.agentMetadata?.pagesCovered ?? 0,
    complete,
    needsYou,
    ...(blockedBy ? { blockedBy } : {}),
    ...navigationCoverage(result, resumed),
    ...(activeOpeningsFallback ? { listsOnlyActiveOpenings: true } : {}),
    ...inventoryFlags({
      cards,
      complete,
      needsYou,
      blockedBy,
      phaseMode,
      result,
      reportedFinish,
    }),
  };
  return inventory;
}

function inventoryFlags({
  cards,
  complete,
  needsYou,
  blockedBy,
  phaseMode,
  result,
  reportedFinish,
}: {
  cards: ListingCard[];
  complete: boolean;
  needsYou: boolean;
  blockedBy: SourceInventory["blockedBy"];
  phaseMode:
    | NonNullable<AgentResult["agentMetadata"]>["phaseCompletionMode"]
    | undefined;
  result: AgentResult;
  reportedFinish: string | false | null | undefined;
}) {
  return {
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
}

function navigationAddresses(
  target: JobDiscoveryTarget,
  startUrl: string,
  portalUrl: string | undefined,
  resumeUrl: string | null,
) {
  return {
    startingUrls: [...new Set([...(resumeUrl ? [resumeUrl] : []), startUrl])],
    navigationHostnames: [
      ...new Set([
        new URL(target.startingUrl).hostname,
        ...(portalUrl ? [new URL(portalUrl).hostname] : []),
        ...(resumeUrl ? [new URL(resumeUrl).hostname] : []),
      ]),
    ],
  };
}

function navigationCoverage(result: AgentResult, resumed: boolean | null) {
  return {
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
  };
}

function navigationKnownUrls(input: CollectionInput, resumed: boolean | null) {
  return createKnownUrlLookupWithDetails({
    ...(resumed && input.collectedUrls
      ? { collectedUrls: (urls) => input.collectedUrls!(urls) }
      : {}),
    ...(input.lookupKnownPostings
      ? { lookupKnownPostings: input.lookupKnownPostings }
      : {}),
    sourceId: input.target.id,
  });
}

function completedNavigation(result: AgentResult) {
  return result.agentMetadata
    ? result.agentMetadata.phaseCompletionMode === "structured_finish" &&
        result.agentMetadata.incomplete === false
    : result.inventoryCompleteness === "complete";
}
