import {
  BatchJobSourceEntrySchema,
  BatchManageJobSourcesInputSchema,
  jobSiteLabel,
  canonicalJobSiteUrl,
  NonEmptyStringSchema,
  type AssistantAddedSourceItem,
  type AssistantMessagePart,
  type BatchSkippedJobSite,
  type JobDetail,
  type JobSite,
  type JobSitePage,
} from "@nestor/contracts";
import { z } from "zod";
import { assistantToolParameters } from "../command-tools";
import {
  type AssistantHandleStore,
  AssistantToolError,
  defineTool,
  json,
} from "../tool-kit";
import { plural } from "./format";
import {
  detectProviderKeyForUrl,
  type JobSourceProbeResult,
  lookupProbedJobSource,
  probeJobSources,
  providerBoardKeyForUrl,
  rememberProbedJobSources,
} from "./job-source-probe";

const Id = NonEmptyStringSchema.max(200);

const LocationsInput = z
  .object({
    jobIds: z
      .array(z.number().int().positive())
      .optional()
      .describe(
        "Saved job IDs. Omit to read jobs attached to or selected on this message in order.",
      ),
  })
  .strict();

const readJobLocationsTool = defineTool({
  name: "read_job_locations",
  group: "jobs",
  description:
    "Compare saved openings together. Returns each board location, work modes, employer location quote and source URL, the latest saved fit limit and a readPosting pointer for read_result. Omit jobIds for jobs attached to or selected on this message. Saved records can be old. Read the full listing and check current employer evidence before making a claim about hiring eligibility.",
  parameters: assistantToolParameters(LocationsInput),
  input: LocationsInput,
  label: () => "Reading job locations",
  effect: "read",
  async execute({ jobIds }, { ports, session }) {
    session.assertCurrent();
    const parsePositiveId = (raw: string): number[] => {
      const id = Number(raw);
      return Number.isSafeInteger(id) && id > 0 ? [id] : [];
    };
    let resolvedIds = jobIds;
    if (resolvedIds === undefined) {
      const mentioned = (session.context?.mentions ?? []).flatMap((ref) =>
        ref.kind === "job" ? parsePositiveId(ref.id) : [],
      );
      if (mentioned.length > 0) {
        resolvedIds = mentioned;
      } else {
        const list = session.context?.list;
        const selected =
          list &&
          (list.listKind === "jobs" ||
            list.listKind === "shortlist" ||
            list.listKind === "applications")
            ? list.selectedIds.flatMap(parsePositiveId)
            : [];
        if (selected.length > 0) {
          resolvedIds = selected;
        } else {
          const focus = session.context?.focus;
          resolvedIds =
            focus && (focus.kind === "job" || focus.kind === "application")
              ? parsePositiveId(focus.id)
              : [];
        }
      }
    }
    const ids = new Set(resolvedIds);
    const records: JobDetail[] = [];
    const missing: number[] = [];
    for (const id of ids) {
      session.assertCurrent();
      const job = await ports.readCommand("get_job", { id });
      if (job) records.push(job);
      else missing.push(id);
    }
    session.assertCurrent();
    const source = records.length
      ? session.handles.put(
          "Full saved postings for location comparison",
          records,
        )
      : null;
    const jobs = records.map((job, cursor) => ({
      id: job.id,
      title: job.title,
      company: job.company,
      url: job.url,
      seenAt: job.seenAt,
      location: job.location,
      workModes: job.workModes,
      listingLocation: job.facts.listingLocation,
      employerPosting: job.facts.employerPosting,
      employerPageLocation: job.facts.employerPageLocation,
      postingUrl: job.facts.applyLinkFollowedUrl ?? job.applyUrl,
      fullListingRead: job.facts.fullListingRead,
      savedLimit: job.fit?.limit,
      fitStale: job.fitStale,
      readPosting: { handle: source?.handle, cursor, limit: 1 },
    }));
    return {
      summary: ids.size
        ? `Read location evidence for ${plural(jobs.length, "saved job")}.${missing.length ? " Some jobs are no longer available." : ""}`
        : "No job IDs supplied. Pass jobIds or attach jobs to the message.",
      data: { jobs, missing },
    };
  },
});

async function readAllExistingSites(
  readCommand: (
    name: "list_sites",
    input: { filter: "all"; limit: number; cursor?: string | null },
  ) => Promise<JobSitePage>,
  signal: AbortSignal,
): Promise<JobSite[]> {
  const sites: JobSite[] = [];
  let cursor: string | null = null;
  for (;;) {
    signal.throwIfAborted();
    const page = await readCommand("list_sites", {
      filter: "all",
      limit: 100,
      cursor,
    });
    for (const row of page.rows) {
      sites.push(row);
    }
    if (!page.nextCursor || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return sites;
}

const checkSourceTool = defineTool({
  name: "check_source",
  group: "jobs",
  description:
    "Runs a source check (the agent learns how to read the site) for one source by id. Optional: sources are searched without one.",
  parameters: json.object({ sourceId: json.string() }, ["sourceId"]),
  input: z.object({ sourceId: Id }),
  label: () => "Checking a job source",
  effect: "external",
  async execute(input, { ports, session }) {
    session.assertCurrent();
    await ports.checkSource(input.sourceId, { signal: session.signal });
    return {
      summary: "The source check finished; get_site shows its result.",
    };
  },
});

// Board aliases can share a feed. Keep each handle's board label and
// saved-job snapshot stable even when the same public read is reused.
const previews = new WeakMap<
  JobSourceProbeResult["sampleJobs"],
  Map<string | null, ReturnType<typeof sourcePreview>>
>();

const FRESH_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/** Parses an ISO date/timestamp or relative posting age ("3 days ago", "2mo") into epoch ms. */
function parseObservedPostedAtMs(
  raw: string | null | undefined,
  nowMs: number,
): number | null {
  const text = raw?.trim();
  if (!text) return null;
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) return direct;
  const lower = text.toLowerCase();
  if (lower === "today" || lower === "just now") return nowMs;
  if (lower === "yesterday") return nowMs - DAY_MS;
  const relative = lower.match(
    /(?:^|\b)(\d+)\s*\+?\s*(h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\b/u,
  );
  if (!relative) return null;
  const count = Number(relative[1]);
  if (!Number.isFinite(count) || count < 0) return null;
  const unit = relative[2]!;
  if (unit.startsWith("h")) return nowMs - count * 3_600_000;
  if (unit.startsWith("d")) return nowMs - count * DAY_MS;
  if (unit.startsWith("w")) return nowMs - count * 7 * DAY_MS;
  if (unit.startsWith("mo")) return nowMs - count * 30 * DAY_MS;
  if (unit.startsWith("y")) return nowMs - count * 365 * DAY_MS;
  return null;
}

interface SourceFreshnessSummary {
  windowDays: number;
  recent7d: number;
  recent30d: number;
  olderThan30d: number;
  expired: number;
  undated: number;
  unsavedRecent30d: number;
  newestPostedAt: string | null;
  oldestPostedAt: string | null;
}

function sourcePreview(
  {
    sampleJobs,
    sampleJobCount,
    pageLinks,
    pageControls,
    canonicalUrl,
  }: JobSourceProbeResult,
  handles: AssistantHandleStore,
  savedIds: (number | null)[],
  nowMs: number,
) {
  function preview<T>(label: string, items: T[]) {
    const first = items.slice(0, 8);
    const stored = items.length ? handles.put(label, items) : null;
    return {
      first,
      read: stored ? { handle: stored.handle, cursor: 0, limit: 8 } : undefined,
      next:
        stored && items.length > first.length
          ? { handle: stored.handle, cursor: first.length, limit: 10 }
          : null,
    };
  }
  // Assign detail cursors in the original order before projecting a subset.
  const rows = sampleJobs.map((job, index) => ({
    ...job,
    savedJobId: savedIds[index]!,
  }));
  const postings = rows.some((job) => job.description || job.pageContext)
    ? handles.put(`Postings from ${canonicalUrl}`, rows)
    : null;
  const listings = rows.map(({ description, ...listing }, cursor) => ({
    ...listing,
    ...((description || listing.pageContext) && postings
      ? { readPosting: { handle: postings.handle, cursor, limit: 1 } }
      : {}),
  }));
  const jobs = preview(`Listings from ${canonicalUrl}`, listings);
  const unsaved = listings.flatMap(
    ({ title, company, location, postedAt, url, savedJobId, readPosting }) =>
      url && savedJobId === null
        ? [{ title, company, location, postedAt, url, readPosting }]
        : [],
  );
  const readUnsaved = unsaved.length
    ? {
        handle: handles.put(
          `Unsaved posting URLs from ${canonicalUrl}`,
          unsaved,
        ).handle,
        cursor: 0,
        limit: 20,
      }
    : undefined;
  let recent7d = 0;
  let recent30d = 0;
  let olderThan30d = 0;
  let expired = 0;
  let undated = 0;
  let newestMs: number | null = null;
  let newestPostedAt: string | null = null;
  let oldestMs: number | null = null;
  let oldestPostedAt: string | null = null;
  const freshUnsavedScored: {
    postedMs: number;
    entry: {
      title: string;
      company: string | null;
      location: string | null;
      postedAt: string | null | undefined;
      url: string;
      readPosting?: { handle: string; cursor: number; limit: number };
    };
  }[] = [];
  for (const listing of listings) {
    const validThroughMs = listing.validThrough
      ? Date.parse(listing.validThrough)
      : Number.NaN;
    if (Number.isFinite(validThroughMs) && validThroughMs < nowMs) {
      expired += 1;
      continue;
    }
    const postedMs = parseObservedPostedAtMs(listing.postedAt, nowMs);
    if (postedMs === null) {
      undated += 1;
      continue;
    }
    const ageMs = nowMs - postedMs;
    if (ageMs <= 7 * DAY_MS) recent7d += 1;
    if (ageMs <= FRESH_WINDOW_DAYS * DAY_MS) {
      recent30d += 1;
      if (listing.url && listing.savedJobId === null) {
        freshUnsavedScored.push({
          postedMs,
          entry: {
            title: listing.title,
            company: listing.company,
            location: listing.location,
            postedAt: listing.postedAt,
            url: listing.url,
            ...(listing.readPosting
              ? { readPosting: listing.readPosting }
              : {}),
          },
        });
      }
    } else {
      olderThan30d += 1;
    }
    const label = listing.postedAt ?? new Date(postedMs).toISOString();
    if (newestMs === null || postedMs > newestMs) {
      newestMs = postedMs;
      newestPostedAt = label;
    }
    if (oldestMs === null || postedMs < oldestMs) {
      oldestMs = postedMs;
      oldestPostedAt = label;
    }
  }
  freshUnsavedScored.sort((left, right) => right.postedMs - left.postedMs);
  const readFreshUnsaved = freshUnsavedScored.length
    ? {
        handle: handles.put(
          `Fresh unsaved postings (<=${FRESH_WINDOW_DAYS}d) from ${canonicalUrl}`,
          freshUnsavedScored.map((item) => item.entry),
        ).handle,
        cursor: 0,
        limit: 20,
      }
    : undefined;
  const freshness: SourceFreshnessSummary | null =
    sampleJobCount === null
      ? null
      : {
          windowDays: FRESH_WINDOW_DAYS,
          recent7d,
          recent30d,
          olderThan30d,
          expired,
          undated,
          unsavedRecent30d: freshUnsavedScored.length,
          newestPostedAt,
          oldestPostedAt,
        };
  const saved = savedIds.filter((id) => id !== null).length;
  const coverage =
    sampleJobCount === null
      ? null
      : {
          saved,
          unsaved: unsaved.length,
          withoutUrl: rows.length - saved - unsaved.length,
        };
  const links = preview(
    `Unverified links from ${canonicalUrl}`,
    pageLinks ?? [],
  );
  const controls = preview(
    `Control labels from ${canonicalUrl}`,
    pageControls ?? [],
  );

  return {
    jobs,
    links,
    controls,
    savedIds,
    coverage,
    freshness,
    readUnsaved,
    readFreshUnsaved,
  };
}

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

const probeJobSourcesTool = defineTool({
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
  },
});

const BatchManageJobSourcesToolInputSchema =
  BatchManageJobSourcesInputSchema.omit({ addedBy: true })
    .extend({
      sources: z
        .array(BatchJobSourceEntrySchema.omit({ provider: true }))
        .default([])
        .describe(
          "Give public URLs with labels, reasons and regions. Required for add. For remove, give URLs or a batchId.",
        ),
      batchId: BatchManageJobSourcesInputSchema.shape.batchId.describe(
        "Use a prior batchId to remove that batch or a subset of it.",
      ),
      requestSummary:
        BatchManageJobSourcesInputSchema.shape.requestSummary.describe(
          "The person's request, saved with the added sites.",
        ),
    })
    .superRefine((value, ctx) => {
      if (value.action === "add" && value.sources.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sources"],
          message: "Provide at least one source URL when action is add.",
        });
      }
      if (
        value.action === "remove" &&
        value.sources.length === 0 &&
        !value.batchId
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sources"],
          message: "Provide source URLs or a batchId when action is remove.",
        });
      }
    });

const batchManageJobSourcesTool = defineTool({
  name: "batch_manage_job_sources",
  group: "jobs",
  description:
    "Adds enabled job sites or removes sites when the person asks for that change. Research or recommendations alone stay read-only. Adds preserve existing sites, record reasons and return a card with per-site removal and batch Undo. Remove by URL, by batchId, or by both to scope removal to matching URLs in that batch. Saved jobs remain.",
  parameters: assistantToolParameters(BatchManageJobSourcesToolInputSchema),
  input: BatchManageJobSourcesToolInputSchema,
  label: (args) =>
    args.action === "remove" ? "Removing job sites" : "Adding job sites",
  effect: "local_write",
  async execute(input, { ports, session }) {
    if (!ports.batchManageJobSources) {
      throw new AssistantToolError(
        "refused",
        "Batch job-site management is not available in this host.",
      );
    }
    session.assertCurrent();

    const preSkippedProviderDuplicates: BatchSkippedJobSite[] = [];
    const seenBoardKeys = new Map<
      string,
      { id: number | null; label: string }
    >();
    if (input.action === "add") {
      const existingSites = await readAllExistingSites(
        (name, query) => ports.readCommand(name, query),
        session.signal,
      );
      for (const site of existingSites) {
        const boardKey = providerBoardKeyForUrl(site.url);
        if (boardKey && !seenBoardKeys.has(boardKey)) {
          seenBoardKeys.set(boardKey, { id: site.id, label: site.label });
        }
      }
    }

    const enrichedSources = input.sources.flatMap((source) => {
      const probed = lookupProbedJobSource(session.handles, source.url);
      const canonical = canonicalJobSiteUrl(source.url);
      const detectedProvider =
        probed?.detectedProvider ??
        (canonical ? detectProviderKeyForUrl(canonical) : null);
      if (input.action === "add" && canonical) {
        const boardKey = providerBoardKeyForUrl(canonical);
        if (boardKey) {
          const existing = seenBoardKeys.get(boardKey);
          if (existing) {
            preSkippedProviderDuplicates.push({
              url: source.url,
              canonicalUrl: canonical,
              label: existing.label,
              existingId: existing.id,
            });
            return [];
          }
          seenBoardKeys.set(boardKey, {
            id: null,
            label: source.label ?? jobSiteLabel(canonical),
          });
        }
      }
      return [
        {
          ...source,
          ...(input.action === "add" && detectedProvider
            ? { provider: detectedProvider }
            : {}),
        },
      ];
    });

    session.assertCurrent();
    const result =
      input.action === "add" && enrichedSources.length === 0
        ? {
            action: "add" as const,
            batchId: input.batchId ?? session.createId("site_batch"),
            added: [],
            skippedDuplicates: [],
            removed: [],
            invalid: [],
            undoId: null,
            undoCount: 0,
          }
        : await ports.batchManageJobSources({
            action: input.action,
            sources: enrichedSources,
            ...(input.batchId ? { batchId: input.batchId } : {}),
            ...(input.requestSummary
              ? { requestSummary: input.requestSummary }
              : {}),
            addedBy: "assistant",
          });
    if (result.added.length > 0 || result.removed.length > 0) {
      ports.publishWorkspaceUpdate();
    }

    if (input.action === "add") {
      const allSkippedDuplicates = [
        ...preSkippedProviderDuplicates,
        ...result.skippedDuplicates,
      ];
      const addedItems: AssistantAddedSourceItem[] = result.added.map(
        (site) => {
          const cached = lookupProbedJobSource(session.handles, site.url);
          const detectedProvider =
            site.provider ??
            cached?.detectedProvider ??
            detectProviderKeyForUrl(site.url);
          return {
            id: site.id,
            label: site.label,
            url: site.url,
            detectedProvider,
            sampleJobCount: cached?.sampleJobCount ?? null,
            reason: site.reason,
            region: site.region,
          };
        },
      );
      const summary =
        result.added.length > 0
          ? `Added ${plural(result.added.length, "job site")}${
              allSkippedDuplicates.length > 0
                ? `; skipped ${plural(allSkippedDuplicates.length, "duplicate")}`
                : ""
            }${
              result.invalid.length > 0
                ? `; ${plural(result.invalid.length, "invalid URL")} left out`
                : ""
            }.`
          : allSkippedDuplicates.length > 0
            ? `No new job sites added; ${plural(allSkippedDuplicates.length, "site was", "sites were")} already in Job sites.`
            : "No valid job sites were added.";

      const batchId = result.batchId ?? session.createId("site_batch");
      let receiptId: string | null = null;
      if (result.undoId !== null && result.added.length > 0) {
        const recorded = await session.recordChange({
          target: "app_command",
          targetId: batchId,
          summary,
          undoCommand: {
            name: "undo_site_change",
            input: { undoId: result.undoId },
            expectedCount: result.undoCount,
          },
          entries: result.added.map((site) => ({
            path: ["sites", String(site.id)],
            kind: "insert" as const,
            before: null,
            after: `${site.label} (${site.url})`,
            index: null,
            label: site.label.slice(0, 160),
          })),
        });
        receiptId = recorded.receipt.id;
      }

      const parts: AssistantMessagePart[] =
        addedItems.length > 0 || allSkippedDuplicates.length > 0
          ? [
              {
                type: "added_sources",
                batchId,
                receiptId,
                summary,
                requestSummary: input.requestSummary ?? null,
                status: "applied",
                added: addedItems,
                skippedDuplicates: allSkippedDuplicates,
              },
            ]
          : [];

      return {
        summary,
        data: {
          batchId,
          added: addedItems,
          skippedDuplicates: allSkippedDuplicates,
          removed: result.removed,
          ...(result.invalid.length > 0 ? { invalid: result.invalid } : {}),
          ...(receiptId ? { receiptId } : {}),
        },
        parts,
      };
    }

    const removeSummary =
      result.removed.length > 0
        ? `Removed ${plural(result.removed.length, "job site")}. Saved jobs remain.`
        : "No matching job sites were removed.";
    const parts: AssistantMessagePart[] = [];
    let receiptId: string | null = null;
    if (result.undoId !== null && result.removed.length > 0) {
      const recorded = await session.recordChange({
        target: "app_command",
        targetId: result.batchId ?? String(result.undoId),
        summary: removeSummary,
        undoCommand: {
          name: "undo_site_change",
          input: { undoId: result.undoId },
          expectedCount: result.undoCount,
        },
        entries: result.removed.map((site) => ({
          path: ["sites", String(site.id)],
          kind: "remove" as const,
          before: `${site.label} (${site.url})`,
          after: null,
          index: null,
          label: site.label.slice(0, 160),
        })),
      });
      receiptId = recorded.receipt.id;
      parts.push(recorded.part);
    }

    return {
      summary: removeSummary,
      data: {
        batchId: result.batchId,
        added: result.added,
        skippedDuplicates: result.skippedDuplicates,
        removed: result.removed,
        ...(result.invalid.length > 0 ? { invalid: result.invalid } : {}),
        ...(receiptId ? { receiptId } : {}),
      },
      parts,
    };
  },
});

export const jobsTools = [
  readJobLocationsTool,
  checkSourceTool,
  probeJobSourcesTool,
  batchManageJobSourcesTool,
];
