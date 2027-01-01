import {
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { withTraceScope } from "@nestor/core/run-trace";
import {
  buildRoleScreenWorkPlaces,
  screenCards,
  roleGoalsKey,
} from "@nestor/browser-agent";
import { type JobSearchSettings } from "@nestor/contracts";
import { type JobSearchContext } from "../run/search-context";
import { type JobSearchEngine } from "./engine-contract";
import type { createEnginePageReader } from "../posting-reads/engine-page-reader";
import { type SearchModel } from "./engine-dependencies";

export const roleScreenGoalsFor = (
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
export function bindCardScreening(
  model: SearchModel,
  {
    readPage,
    timing,
  }: Pick<ReturnType<typeof createEnginePageReader>, "readPage" | "timing">,
) {
  const { client, modelContext, onUsage } = model;
  const decisions = new Map<string, Map<string, boolean>>();
  return (
    input: Parameters<JobSearchEngine["screenCards"]>[0],
  ): ReturnType<JobSearchEngine["screenCards"]> => {
    const goals = roleScreenGoalsFor(input.context, input.settings);
    const key = roleGoalsKey(goals);
    let cache = decisions.get(key);
    if (!cache) {
      cache = new Map();
      decisions.set(key, cache);
      if (decisions.size > 8) decisions.delete(decisions.keys().next().value!);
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
              lookupKnownUrls: (urls) => Promise.resolve(input.knownUrls(urls)),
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
  };
}
