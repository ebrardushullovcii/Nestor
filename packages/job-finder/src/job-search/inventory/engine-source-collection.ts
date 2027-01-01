import {
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { withTraceScope } from "@nestor/core/run-trace";
import {
  cardScreeningFingerprint,
  collectSource,
  selectRelevantDirectories,
  roleGoalsKey,
} from "@nestor/browser-agent";
import { type JobSearchSettings, type ListingCard } from "@nestor/contracts";
import { type JobSearchEngine } from "../discovery/engine-contract";
import type { createEnginePageReader } from "../posting-reads/engine-page-reader";
import { roleScreenGoalsFor } from "../discovery/engine-screening";
import { undatedPagination } from "../posting-reads/engine-pagination";
import {
  bindBrowserNavigation,
  type NavigationBlocker,
} from "../posting-reads/engine-browser-navigation";
import {
  type ListingSearchEngineDeps,
  type SearchModel,
} from "../discovery/engine-dependencies";

type CollectionInput = Parameters<JobSearchEngine["collectSource"]>[0];
const MS_PER_DAY = 86_400_000;
const postedWithinDaysOf = (
  postedWithin: JobSearchSettings["postedWithin"],
): number | null =>
  postedWithin === "week" ? 7 : postedWithin === "month" ? 30 : null;
export function bindSourceCollection(
  deps: ListingSearchEngineDeps,
  { client, modelContext, onUsage }: SearchModel,
  { readPage }: Pick<ReturnType<typeof createEnginePageReader>, "readPage">,
): JobSearchEngine["collectSource"] {
  return async (input) => {
    const { target, signal, settings, context } = input;
    const browserPermissions = context.readBrowserPermissions
      ? await context.readBrowserPermissions()
      : context.browserPermissions;
    const browserAccessAuthorized =
      browserPermissions?.signIn === true ||
      browserPermissions?.createAccounts === true ||
      browserPermissions?.solveCaptchas === true;
    const guidance = sourceGuidance(input);
    // The browser collector merges the fallback's cards and coverage. Keep
    // the model's access reason alongside that merged result.
    const blocker: NavigationBlocker = {
      blockedBy: undefined,
      parkedSecurityCheck: false,
    };
    const navigateFallback = bindBrowserNavigation(
      input,
      deps,
      guidance,
      blocker,
    );
    const screenGoals = roleScreenGoalsFor(context, settings);
    const screenGoalsKey = roleGoalsKey(screenGoals);
    const postedWithinDays = postedWithinDaysOf(settings.postedWithin);
    const postedWithinCutoffMs =
      postedWithinDays !== null
        ? Date.now() - postedWithinDays * MS_PER_DAY
        : null;
    const decideUndatedPagination = undatedPagination(
      input,
      { client, modelContext, onUsage },
      { screenGoals, postedWithinDays },
    );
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
      ...seenCardLookup(input, screenGoalsKey),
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
    const { blockedBy, parkedSecurityCheck } = blocker;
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
  };
}

function sourceGuidance({ context, target }: CollectionInput): string[] {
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
  return [
    ...(artifact?.navigationGuidance ?? []),
    ...(artifact?.searchGuidance ?? []),
    ...(target.customInstructions ? [target.customInstructions] : []),
  ];
}

function seenCardLookup(input: CollectionInput, screenGoalsKey: string) {
  return {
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
  };
}
