import { type JobSourceProbeResult } from "../../../job-sites/probing/source-probe-evidence";
import { sourcePreview } from "./job-source-previews";
import { readAllExistingSites } from "./existing-job-sites";
import { type AssistantHandleStore, defineTool } from "../../turns/tool-kit";
import { canonicalJobSiteUrl } from "@nestor/contracts";
import { z } from "zod";
import { assistantToolParameters } from "../../actions/command-tools";
import { plural } from "../job-and-tool-display";
import { probeJobSources } from "../../../job-sites/probing/source-probe";

interface ProbedSourceFacts {
  canonicalUrl: string;
  detectedProvider: string | null;
  sampleJobCount: number | null;
}

// The host already owns one handle store per conversation. Expire facts
// with that conversation, without evicting earlier URLs from a large batch.
const probeCacheByConversation = new WeakMap<
  AssistantHandleStore,
  Map<string, ProbedSourceFacts>
>();

function rememberProbedJobSources(
  handles: AssistantHandleStore,
  results: readonly JobSourceProbeResult[],
): void {
  const bucket =
    probeCacheByConversation.get(handles) ??
    new Map<string, ProbedSourceFacts>();
  probeCacheByConversation.set(handles, bucket);
  for (const item of results) {
    if (!item.canonicalUrl) continue;
    const facts: ProbedSourceFacts = {
      canonicalUrl: item.canonicalUrl,
      detectedProvider: item.detectedProvider,
      sampleJobCount: item.sampleJobCount,
    };
    bucket.set(item.canonicalUrl, facts);
    bucket.set(canonicalJobSiteUrl(item.url) ?? item.url, facts);
  }
}

export function lookupProbedJobSource(
  handles: AssistantHandleStore,
  url: string,
): ProbedSourceFacts | null {
  return (
    probeCacheByConversation
      .get(handles)
      ?.get(canonicalJobSiteUrl(url) ?? url) ?? null
  );
}

// Board aliases can share a feed. Keep each handle's board label and
// saved-job snapshot stable even when the same public read is reused.
const previews = new WeakMap<
  JobSourceProbeResult["sampleJobs"],
  Map<string | null, ReturnType<typeof sourcePreview>>
>();

const ProbeJobSourcesInputSchema = z
  .object({
    refresh: z
      .boolean()
      .optional()
      .describe("Fetch these URLs again even if already read this turn."),
    urls: z
      .array(z.string().trim().min(1))
      .min(1)
      .describe(
        "Candidate job-board or careers-page URLs to check concurrently.",
      ),
  })
  .strict();

export const probeJobSourcesTool = defineTool({
  name: "probe_job_sources",
  group: "jobs",
  description:
    "Read public feeds and HTML for candidate or explicitly named job-board URLs (not as a fallback when a job search has no enabled sites). A failed, timed-out, 403/429/5xx, or challenged HTTP probe is not proof that an existing saved site is permanently broken. Each board entry reports evidence ('feed' vs 'page'), activeFeedVerified (whether the ATS feed only serves open reqs), coverage (saved, unsaved, withoutUrl) and freshness (recent7d, recent30d, olderThan30d, expired, undated, unsavedRecent30d, newestPostedAt) so fresh open roles stay distinct from total raw listings. Always translate these fields into plain English when writing to the person (e.g. 'active direct ATS feed', 'posted in the last 30 days', 'older than 30 days'); never print camelCase property names in replies or recommendation reasons. A null count means unknown; zero means none observed; sampleJobCount is never a board total. Use read_result with readFreshUnsaved for newest-first unsaved openings posted within 30 days, readUnsaved for all unsaved rows, readJobs for every row in source order with savedJobId, and readPosting for full evidence. Inspect feed warnings. readLinks and readControls expose unverified page links, cards, frames and controls. Successful public reads are reused this turn unless refresh is true.",
  parameters: assistantToolParameters(ProbeJobSourcesInputSchema),
  input: ProbeJobSourcesInputSchema,
  label: (args) => {
    const count = Array.isArray(args.urls) ? args.urls.length : 0;
    return count > 0
      ? `Checking ${plural(count, "candidate job site")}`
      : "Checking candidate job sites";
  },
  effect: "read",
  async execute(input, { ports, session }) {
    session.assertCurrent();
    const existingSites = await readAllExistingSites(
      (name, query) => ports.readCommand(name, query),
      session.signal,
    );
    const byUrl = new Map(
      existingSites.map(({ id, label, url, enabled }) => [
        url,
        { id, label, url, enabled },
      ]),
    );
    const probeInput = {
      urls: input.urls,
      turn: session,
      refresh: input.refresh,
      existingSiteUrls: existingSites.map((site) => site.url),
      signal: session.signal,
    };
    const results = ports.probeJobSources
      ? await ports.probeJobSources(probeInput)
      : await probeJobSources(probeInput);
    session.assertCurrent();
    // Only look up published posting URLs. A board, a link on its page and a
    // missing URL say nothing about whether a particular job was saved.
    const urls = new Set<string>();
    for (const { sampleJobs } of results)
      for (const { url } of sampleJobs) if (url) urls.add(url);
    const matches = urls.size
      ? await ports.readCommand("saved_jobs_by_url", { urls: [...urls] })
      : [];
    session.assertCurrent();
    const saved = new Map(matches.map(({ url, id }) => [url, id]));
    rememberProbedJobSources(session.handles, results);
    const nowMs = (() => {
      const parsed = Date.parse(session.now?.() ?? "");
      return Number.isFinite(parsed) ? parsed : Date.now();
    })();
    const reachableCount = results.filter((item) => item.reachable).length;
    const alreadyAddedCount = results.filter(
      (item) => item.alreadyAdded,
    ).length;
    const challengedCount = results.filter(
      (item) => item.antiBotDetected,
    ).length;
    const failedCount = results.length - reachableCount;
    const views = results.map((item) => {
      const boards =
        previews.get(item.sampleJobs) ??
        new Map<string | null, ReturnType<typeof sourcePreview>>();
      const prior = boards.get(item.canonicalUrl);
      const ids = item.sampleJobs.map(({ url }) =>
        url ? (saved.get(url) ?? null) : null,
      );
      if (prior && ids.every((id, i) => prior.savedIds[i] === id)) return prior;
      const view = sourcePreview(item, session.handles, ids, nowMs);
      boards.set(item.canonicalUrl, view);
      previews.set(item.sampleJobs, boards);
      return view;
    });
    const reused = results.filter((item) => item.reusedThisTurn).length;
    const totalRecent30d = views.reduce(
      (sum, view) => sum + (view.freshness?.recent30d ?? 0),
      0,
    );
    const totalOlderThan30d = views.reduce(
      (sum, view) => sum + (view.freshness?.olderThan30d ?? 0),
      0,
    );
    const totalExpired = views.reduce(
      (sum, view) => sum + (view.freshness?.expired ?? 0),
      0,
    );
    const summaryParts = [
      `Probed ${plural(results.length, "candidate URL")}: ${reachableCount} successful responses`,
      ...(reused ? [`${reused} reused this turn`] : []),
      ...(alreadyAddedCount > 0 ? [`${alreadyAddedCount} already added`] : []),
      ...(totalRecent30d > 0 || totalOlderThan30d > 0 || totalExpired > 0
        ? [
            `${totalRecent30d} posted <=30d${totalOlderThan30d > 0 ? `, ${totalOlderThan30d} older >30d` : ""}${totalExpired > 0 ? `, ${totalExpired} expired` : ""}`,
          ]
        : []),
      ...(failedCount > 0 ? [`${failedCount} unsuccessful`] : []),
      ...(challengedCount > 0
        ? [`${challengedCount} with challenge markers`]
        : []),
    ];
    return renderProbeResults({ results, views, byUrl, summaryParts });
  },
});

function renderProbeResults({
  results,
  views,
  byUrl,
  summaryParts,
}: {
  results: JobSourceProbeResult[];
  views: ReturnType<typeof sourcePreview>[];
  byUrl: ReadonlyMap<
    string,
    { id: number; label: string; url: string; enabled: boolean }
  >;
  summaryParts: string[];
}) {
  return {
    summary: `${summaryParts.join(", ")}.`,
    data: {
      // Keep the board index before the previews so even a paged response
      // exposes direct reads for boards beyond the first chunk of JSON.
      boards: results.map((item, i) => {
        const {
          jobs,
          links,
          controls,
          coverage,
          freshness,
          readUnsaved,
          readFreshUnsaved,
        } = views[i]!;
        return {
          url: item.url,
          ...(item.canonicalUrl && item.canonicalUrl !== item.url
            ? { canonicalUrl: item.canonicalUrl }
            : {}),
          reusedThisTurn: !!item.reusedThisTurn,
          alreadyAdded: item.alreadyAdded,
          ...(item.alreadyAdded
            ? { existing: item.existingUrls.map((url) => byUrl.get(url)) }
            : {}),
          ...(item.evidence ? { evidence: item.evidence } : {}),
          ...(item.detectedProvider
            ? { detectedProvider: item.detectedProvider }
            : {}),
          ...(item.activeFeedVerified ? { activeFeedVerified: true } : {}),
          sampleJobCount: item.sampleJobCount,
          coverage,
          ...(freshness ? { freshness } : {}),
          ...(readFreshUnsaved ? { readFreshUnsaved } : {}),
          readUnsaved,
          readJobs: jobs.read,
          readLinks: links.read,
          readControls: controls.read,
        };
      }),
      results: results.map(
        (
          {
            pageLinks,
            pageControls,
            existingUrls,
            sampleTitles,
            sampleLocations,
            ...result
          },
          i,
        ) => {
          const {
            jobs,
            links,
            controls,
            coverage,
            freshness,
            readFreshUnsaved,
          } = views[i]!;
          return {
            ...result,
            coverage,
            freshness,
            ...(readFreshUnsaved ? { readFreshUnsaved } : {}),
            distinctSampleTitles: sampleTitles.length,
            distinctSampleLocations: sampleLocations.length,
            existing: existingUrls.map((url) => byUrl.get(url)),
            sampleJobs: jobs.first,
            nextRead: jobs.next,
            ...(pageLinks?.length
              ? { pageLinks: links.first, nextLinks: links.next }
              : {}),
            ...(pageControls?.length
              ? { pageControls: controls.first, nextControls: controls.next }
              : {}),
          };
        },
      ),
    },
  };
}
