import { createProfileCommandHandlers } from "./profile/profile-commands";
import type { SiteProfileService } from "./job-sites/site-profile-service";
import { createSourceLeadReader } from "./job-sites/source-leads";
import { stopPersistedRunningSearch } from "./job-search/stop-persisted-search";
import {
  detectProviderKeyForUrl,
  providerBoardKeyForUrl,
} from "./job-sites/source-probe-address";
import { probeJobSources } from "./job-sites/source-probe";
import {
  readSourceOpenings,
  sourceOpeningRows,
} from "./job-sites/source-openings";
import type { JobSourceProbeResult } from "./job-sites/source-probe-evidence";
import { listingFactsFromPosting } from "./job-search/browser-listing-read";
import {
  JOB_COMMANDS,
  canonicalJobSiteUrl,
  siteComparisonKey,
  type JobPosting,
  type SaveFoundJobsResult,
  type JobCommandName,
  type JobCommandOutputs,
  type JobSearchSettings,
  type JobSearchStatus,
} from "@nestor/contracts";
import {
  createAiUsageStore,
  createDailyRunStore,
  createJobSitesStore,
  createProfileStore,
  createSearchSourcesStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import type { z } from "zod";

/** What the commands need from the search runner. */
export interface JobSearchControl {
  start(settings: JobSearchSettings): Promise<unknown>;
  stop(): void;
  retrySource(id: number): Promise<unknown>;
  keepReading(id?: number): Promise<unknown>;
  status(): JobSearchStatus;
  /** Scores new jobs and saved jobs that are due for a refresh. */
  scoreUnscored(explicit?: boolean, ids?: readonly number[]): Promise<number>;
  prioritizeFit?(ids: readonly number[]): void;
}

/**
 * Saves collected postings from a page or public feed into Find jobs.
 * A posting that matches a saved job keeps that job's stage.
 * `applyOnThisPage` is the person choosing where to apply:
 * the job applies on this page's form even when it was saved from another
 * site first.
 */
export function savePageJobs(
  store: JobStore,
  input: {
    postings: readonly JobPosting[];
    pageUrl: string;
    applyOnThisPage?: boolean;
    /** This page supplied the vacancy body, rather than a results card. */
    fullListingRead?: boolean;
    /** The board that advertised this selection, independent of the landing page. */
    board?: {
      sourceId: string;
      sourceLabel: string;
      listingLocation?: string;
      listingCardText?: string;
    };
  },
): SaveFoundJobsResult {
  const site = new URL(input.pageUrl).hostname;
  return store.transaction(() => {
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: input.postings.map((posting) => ({
        title: posting.title,
        company: posting.company,
        location: posting.location,
        workModes: posting.workMode,
        url: posting.canonicalUrl,
        ...(input.postings.length === 1 &&
        input.fullListingRead === true &&
        posting.canonicalUrl !== input.pageUrl
          ? { alternateUrls: [input.pageUrl] }
          : {}),
        applyUrl: posting.applicationUrl,
        sourceId: input.board?.sourceId ?? `page:${site}`,
        sourceLabel: input.board?.sourceLabel ?? site,
        sourceJobId: posting.sourceJobId,
        postedAt: posting.postedAt,
        salaryText: posting.salaryText,
        salaryMin: posting.normalizedCompensation.minAmount ?? null,
        salaryMax: posting.normalizedCompensation.maxAmount ?? null,
        salaryCurrency: posting.normalizedCompensation.currency ?? null,
        seniority: posting.seniority,
        employmentType: posting.employmentType,
        summary: posting.summary,
        description: posting.description,
        // A results card is saved as one, so the resume writer reads its
        // posting first; a full page read carries its facts.
        facts: {
          ...listingFactsFromPosting(posting, input.fullListingRead === true),
          ...(input.board?.listingLocation
            ? { listingLocation: input.board.listingLocation }
            : {}),
          ...(input.board?.listingCardText
            ? { listingCardText: input.board.listingCardText }
            : {}),
        },
      })),
    });
    const [posting] = input.postings;
    const [id] = saved.ids;
    if (input.applyOnThisPage && input.postings.length === 1 && posting && id)
      store
        .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run(posting.applicationUrl ?? input.pageUrl, id);
    return saved;
  });
}

function previewWarning(probe: JobSourceProbeResult): string | null {
  if (probe.evidence === "feed") return probe.feed?.warning ?? null;
  if (probe.evidence === null) return probe.error;

  // Feed errors can include instructions for saved sites (Edit, next search).
  // A candidate has neither, and the page can still publish usable records.
  const warnings: string[] = [];
  if (probe.feed?.warning) {
    const status = probe.feed.statusCode;
    const detail = status && status >= 400 ? ` (HTTP ${status})` : "";
    warnings.push(`Could not read the job feed${detail}.`);
  }
  if (probe.error) warnings.push(probe.error);
  else if (probe.antiBotDetected)
    warnings.push(
      "The site showed a verification challenge. Coverage may be limited.",
    );
  else if (probe.sampleJobCount === null)
    warnings.push("Could not verify openings from the public page.");
  else warnings.push("The public page may show only some openings.");
  return warnings.join(" ");
}

type Handlers = {
  [K in JobCommandName]: (
    input: z.output<(typeof JOB_COMMANDS)[K]["input"]>,
  ) => JobCommandOutputs[K] | Promise<JobCommandOutputs[K]>;
};

export type RunJobCommand = <K extends JobCommandName>(
  name: K,
  input: unknown,
) => Promise<JobCommandOutputs[K]>;

class UnknownJobCommandError extends Error {
  constructor(name: string) {
    super(`There is no job command named ${name}.`);
  }
}

/**
 * Runs one job command after checking its input. The preload bridge and the
 * Assistant both call this, so a person and the chat can do the same things.
 * `search` is resolved on first use: the runner needs the browser and AI.
 */
export function createJobCommandRunner(deps: {
  store: JobStore;
  /** Builds or returns the search runner; without it searches cannot start. */
  search?: () => Promise<JobSearchControl>;
  siteProfiles?: () => Promise<
    Pick<SiteProfileService, "start" | "stop" | "open">
  >;
  /** The runner if it already exists, so status reads never start it. */
  currentSearch?: () => JobSearchControl | null;
  /** Called when Stop arrives while no runner is loaded yet (e.g. cold or booting resume). */
  onStopPendingSearch?: () => void;
  /** Resolved AI scorer model/provider metadata for cost preview disclosure. */
  readScorerRoute?: () =>
    | { model?: string | null; provider?: string | null }
    | Promise<{ model?: string | null; provider?: string | null }>;
}): RunJobCommand {
  const { store } = deps;
  const sites = createJobSitesStore(store);
  const siteProfiles = () =>
    deps.siteProfiles?.() ??
    Promise.reject(
      new Error("Open Job Finder to manage accounts on job sites."),
    );
  const search = () =>
    deps.search?.() ??
    Promise.reject(new Error("Searching is not available here."));
  const current = () => deps.currentSearch?.() ?? null;
  const status = (): JobSearchStatus =>
    current()?.status() ?? readPersistedJobSearchStatus(store);
  const scorerRoute = async () =>
    deps.readScorerRoute
      ? Promise.resolve(deps.readScorerRoute()).catch(() => undefined)
      : undefined;
  let viewRequest = 0;
  const handlers: Handlers = {
    ...createProfileCommandHandlers(store),
    list_jobs: (input) => store.listJobs(input),
    count_jobs: (input) => ({ total: store.countJobs(input) }),
    fit_summary: ({ minFit }) => {
      const eligibility = createProfileStore(store).read().workEligibility;
      return {
        ...store.fitSummary(minFit),
        workCountries: [
          ...eligibility.authorizedWorkCountries,
          ...(eligibility.limitedWorkPermissions ?? []).map(
            (permission) => permission.country,
          ),
        ],
      };
    },
    prioritize_fit: ({ ids }) => {
      const request = ++viewRequest;
      const runner = current();
      if (runner) runner.prioritizeFit?.(ids);
      else if (ids.length)
        void search()
          .then((ready) => {
            if (request === viewRequest) ready.prioritizeFit?.(ids);
          })
          .catch(() => undefined);
      return null;
    },
    get_job: ({ id }) => store.getJob(id),
    stage_counts: () => store.stageCounts(),
    move_jobs: (input) => {
      const result = store.moveJobs(input);
      // A job shown again after the search hid it has no fit yet.
      if (
        result.moved > 0 &&
        input.to !== "hidden" &&
        store.unscoredJobIds(1).length > 0
      ) {
        void search()
          .then((runner) => runner.scoreUnscored())
          .catch(() => undefined);
      }
      return result;
    },
    undo_move: ({ moveId }) => store.undoMove(moveId),
    list_sites: (input) => sites.list(input),
    saved_jobs_by_url: ({ urls }) =>
      Array.from(store.knownListingsByUrl(urls), ([url, { id }]) => ({
        url,
        id,
      })),
    list_source_leads: createSourceLeadReader(sites),
    preview_source_lead: async ({ url }) => {
      const [probe] = await probeJobSources({
        urls: [url],
        existingSiteUrls: [],
      });
      if (!probe) throw new Error("No preview returned for this job site.");
      const rows = sourceOpeningRows(probe);
      const saved = store.knownListingsByUrl(
        rows.flatMap((job) => (job.url ? [job.url] : [])),
      );
      return {
        checkedAt: new Date().toISOString(),
        evidence: probe.evidence,
        warning: previewWarning(probe),
        count: probe.sampleJobCount,
        openings: rows.map(
          ({ title, location, url, postedAt, unverified }) => ({
            ...(unverified ? { unverified } : {}),
            title,
            location,
            url,
            postedAt: postedAt ?? null,
            savedJobId: url ? (saved.get(url)?.id ?? null) : null,
          }),
        ),
      };
    },
    save_source_openings: async (input) => {
      const urls = [...new Set(input.openingUrls)];
      const prior = store.knownListingsByUrl(urls);
      const matchedSite = sites.matchRecommendations(
        [input.url],
        providerBoardKeyForUrl,
      )[0]?.saved;
      const { selection, failures } = await readSourceOpenings({
        url: input.url,
        openingUrls: urls.filter((url) => !prior.has(url)),
        boardLabel: matchedSite?.label,
      });
      const { saved, missing, failed } = store.transaction(() => {
        const saved: JobCommandOutputs["save_source_openings"]["saved"] = [];
        const missing: string[] = [];
        const failed: { url: string; reason: string }[] = [];
        const site = sites.matchRecommendations(
          [input.url],
          providerBoardKeyForUrl,
        )[0]?.saved;
        const host = new URL(input.url).hostname;
        const source = site
          ? { sourceId: String(site.id), sourceLabel: site.label }
          : { sourceId: `page:${host}`, sourceLabel: host };
        // A shared host can issue the same requisition number on several
        // boards. A saved site already supplies its own namespace.
        const boardKey = siteComparisonKey(input.url);
        for (const url of urls) {
          const posting = selection.get(url);
          // A different selection or concurrent save may already own either
          // the advertised address or the landing URL. Leave its history intact.
          const known = store.knownListingsByUrl(
            posting ? [url, posting.canonicalUrl] : [url],
          );
          const existing =
            known.get(url) ?? (posting && known.get(posting.canonicalUrl));
          let id = existing?.id;
          let added = false;
          if (!id) {
            if (!posting) {
              const reason = failures.get(url);
              if (reason) failed.push({ url, reason });
              else missing.push(url);
              continue;
            }
            // Only the selected card can be an alias, never the board.
            const result = savePageJobs(store, {
              pageUrl: url,
              postings: [
                site || posting.sourceJobId === url
                  ? posting
                  : {
                      ...posting,
                      sourceJobId: JSON.stringify([
                        boardKey,
                        posting.sourceJobId,
                      ]),
                    },
              ],
              fullListingRead: true,
              board: {
                ...source,
                ...(posting.listingLocation
                  ? { listingLocation: posting.listingLocation }
                  : {}),
                ...(posting.listingCardText
                  ? { listingCardText: posting.listingCardText }
                  : {}),
              },
            });
            id = result.ids[0];
            added = !!result.added.length;
          }
          const stage = added ? "found" : id && store.getJob(id)?.stage;
          if (!id || !stage)
            throw new Error("Could not save the selected opening.");
          saved.push({ url, id, stage, added });
        }
        return { saved, missing, failed };
      });
      const ids = saved.filter((item) => item.added).map((item) => item.id);
      if (ids.length && deps.search) {
        void search()
          .then((runner) => runner.scoreUnscored(true, ids))
          .catch(() => undefined);
      }
      return { saved, missing, ...(failed.length ? { failed } : {}) };
    },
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
    start_search: async (settings) => {
      const runner = await search();
      await runner.start(settings);
      return runner.status();
    },
    retry_source: async ({ id }) => {
      const runner = await search();
      await runner.retrySource(id);
      return runner.status();
    },
    keep_reading: async ({ id }) => {
      const runner = await search();
      await runner.keepReading(id);
      return runner.status();
    },
    stop_search: () => {
      const active = current();
      if (active) {
        active.stop();
      } else {
        stopPersistedRunningSearch(store);
        deps.onStopPendingSearch?.();
      }
      return status();
    },
    retry_fit: async () => {
      const runner = await search();
      void runner.scoreUnscored(true).catch(() => undefined);
      return runner.status();
    },
    fit_history: ({ id }) => store.fitHistory(id),
    rescore_saved_preview: async ({ scope }) =>
      store.previewSavedJobsRescore(scope, await scorerRoute()),
    rescore_selected_preview: async (selection) =>
      store.previewSelectedFits(selection, await scorerRoute()),
    rescore_selected_jobs: async ({ ids }) => {
      // A cold search service can fail to start. Don't mark a rejected
      // request as queued. The transaction rechecks the IDs after startup.
      const active = current();
      if (!active && !store.hasSavedJobsToRescore("found", ids))
        return { queued: 0, status: status() };
      const runner = active ?? (await search());
      const queued = store.queueSelectedFits(ids);
      if (!queued.length) return { queued: 0, status: status() };
      void runner.scoreUnscored(true, queued).catch(() => undefined);
      return { queued: queued.length, status: runner.status() };
    },
    rescore_saved_jobs: async ({ scope }) => {
      const active = current();
      if (!active && !store.hasSavedJobsToRescore(scope))
        return { queued: 0, status: status() };
      const runner = active ?? (await search());
      const { queued, alreadyQueued } = store.queueSavedJobsRescore(scope);
      const total = queued + alreadyQueued;
      if (total === 0) {
        return { queued: 0, status: status() };
      }
      void runner.scoreUnscored(true).catch(() => undefined);
      return { queued: total, status: runner.status() };
    },
    search_status: () => status(),
    daily_run_report: (query) => createDailyRunStore(store).readReport(query),
    list_search_sources: (query) => createSearchSourcesStore(store).list(query),
  };

  return async (name, input) => {
    if (!Object.hasOwn(JOB_COMMANDS, name)) {
      throw new UnknownJobCommandError(String(name));
    }
    const parsed: unknown = JOB_COMMANDS[name].input.parse(input ?? {});
    const handler = handlers[name] as (value: unknown) => unknown;
    return (await handler(parsed)) as JobCommandOutputs[typeof name];
  };
}
