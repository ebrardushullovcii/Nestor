import { searchForJobCommand } from "../../job-search/run/job-search-commands";
import type { JobCommandOutputs } from "@nestor/contracts";
import { siteComparisonKey } from "@nestor/contracts";
import type { createJobSitesStore, JobStore } from "@nestor/db/job-store";
import { savePageJobs } from "../../job-search/discovery/save-page-jobs";
import type {
  JobCommandHandlers,
  JobSearchControl,
} from "../../job-search/run/job-command-contracts";
import { createSourceLeadReader } from "../route-evidence/source-leads";
import { providerBoardKeyForUrl } from "../probing/source-probe-address";
import { probeJobSources } from "../probing/source-probe";
import { readSourceOpenings, sourceOpeningRows } from "./source-openings";
import type { JobSourceProbeResult } from "../probing/source-probe-evidence";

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

export function createSourceOpeningHandlers(
  store: JobStore,
  sites: ReturnType<typeof createJobSitesStore>,
  deps: { search?: () => Promise<JobSearchControl> },
): Pick<
  JobCommandHandlers,
  "list_source_leads" | "preview_source_lead" | "save_source_openings"
> {
  return {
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
        void searchForJobCommand(deps)
          .then((runner) => runner.scoreUnscored(true, ids))
          .catch(() => undefined);
      }
      return { saved, missing, ...(failed.length ? { failed } : {}) };
    },
  };
}
