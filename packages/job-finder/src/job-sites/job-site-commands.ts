import { canonicalJobSiteUrl } from "@nestor/contracts";
import {
  createAiUsageStore,
  type createJobSitesStore,
  type JobStore,
} from "@nestor/db/job-store";
import type { JobCommandHandlers } from "../job-search/run/job-command-contracts";
import type { SiteProfileService } from "./site-profile-service";
import {
  detectProviderKeyForUrl,
  providerBoardKeyForUrl,
} from "./probing/source-probe-address";

export function createJobSiteCommandHandlers(
  store: JobStore,
  sites: ReturnType<typeof createJobSitesStore>,
  siteProfiles: () => Promise<
    Pick<SiteProfileService, "start" | "stop" | "open">
  >,
): Pick<
  JobCommandHandlers,
  | "list_sites"
  | "list_site_yield"
  | "get_site"
  | "setup_site_profile"
  | "stop_site_profile"
  | "open_site_profile"
  | "review_site_profile"
  | "add_sites"
  | "match_recommended_sites"
  | "add_recommended_sites"
  | "update_site"
  | "remove_site"
  | "set_sites_enabled"
  | "undo_site_change"
> {
  return {
    list_sites: (input) => sites.list(input),
    list_site_yield: ({ windowDays, siteIds, ...query }) => {
      const nowMs = Date.now();
      const cutoffMs = nowMs - windowDays * 86_400_000;
      const { rows, total, nextCursor } = sites.list(query, {
        cutoffMs,
        siteIds,
      });
      // An empty siteIds list means all sites to the usage store.
      const bySiteId = rows.length
        ? createAiUsageStore(store).siteYieldMetrics({
            nowMs,
            windowDays,
            siteIds: rows.map(({ id }) => id),
          }).bySiteId
        : {};
      return {
        windowDays,
        since: new Date(cutoffMs).toISOString(),
        generatedAt: new Date(nowMs).toISOString(),
        total,
        nextCursor,
        rows: rows.map((site) => ({ ...site, metrics: bySiteId[site.id]! })),
      };
    },
    get_site: ({ id }) => sites.get(id),
    setup_site_profile: async ({ id }) => (await siteProfiles()).start(id),
    stop_site_profile: async ({ id }) => (await siteProfiles()).stop(id),
    open_site_profile: async ({ id }) => (await siteProfiles()).open(id),
    review_site_profile: ({ id, reportedAt }) =>
      sites.reviewSiteProfile(id, reportedAt),
    add_sites: (input) => ({ ...sites.add(input), ...sites.takeUndo() }),
    match_recommended_sites: ({ urls, examples }) => {
      const sitesByUrl = sites.matchRecommendations(
        urls,
        providerBoardKeyForUrl,
      );
      if (!examples?.length) return sitesByUrl;
      const known = store.knownListingsByUrl(
        examples.filter((url): url is string => url !== null),
      );
      return sitesByUrl.map((site, index) => {
        const url = examples[index];
        const existing = url && known.get(url);
        return existing
          ? { ...site, savedOpening: { url, id: existing.id } }
          : site;
      });
    },
    add_recommended_sites: ({ sources, requestSummary, fromSavedJobs }) => {
      const result = sites.batchManage(
        {
          action: "add",
          addedBy: fromSavedJobs ? "user" : "assistant",
          requestSummary,
          sources: sources.map((source) => {
            const url = canonicalJobSiteUrl(source.url);
            return {
              ...source,
              provider:
                source.provider ?? (url && detectProviderKeyForUrl(url)),
            };
          }),
        },
        providerBoardKeyForUrl,
      );
      return { ...result, ...sites.takeUndo() };
    },
    update_site: (input) => {
      const site = sites.update(input);
      const undo = sites.takeUndo();
      return site ? { ...site, ...undo } : null;
    },
    remove_site: ({ id }) => ({
      removed: sites.remove(id),
      ...sites.takeUndo(),
    }),
    set_sites_enabled: (input) => ({
      changed: sites.setEnabled(input),
      ...sites.takeUndo(),
    }),
    undo_site_change: ({ undoId }) => sites.undo(undoId),
  };
}
