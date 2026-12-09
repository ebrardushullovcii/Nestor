import {
  canonicalJobSiteUrl,
  NonEmptyStringSchema,
  siteComparisonKey,
  type AssistantAddedSourceItem,
  type AssistantMessagePart,
  type BatchSkippedJobSite,
  type JobSite,
  type JobSitePage,
} from "@nestor/contracts";
import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../tool-kit";
import { plural } from "./format";
import {
  detectProviderKeyForUrl,
  lookupProbedJobSource,
  probeJobSources,
  providerBoardKeyForUrl,
  rememberProbedJobSources,
} from "./job-source-probe";

const Id = NonEmptyStringSchema.max(200);
const MAX_SITE_LIST_PAGES = 50;

async function readAllExistingSites(
  readCommand: (
    name: "list_sites",
    input: { filter: "all"; limit: number; cursor?: string | null },
  ) => Promise<JobSitePage>,
  signal: AbortSignal,
): Promise<JobSite[]> {
  const sites: JobSite[] = [];
  let cursor: string | null = null;
  for (let pageIndex = 0; pageIndex < MAX_SITE_LIST_PAGES; pageIndex += 1) {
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

export const checkSourceTool = defineTool({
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

export const probeJobSourcesTool = defineTool({
  name: "probe_job_sources",
  group: "jobs",
  description:
    "Concurrently checks candidate job-board or careers-page URLs using existing public ATS feed detection (Greenhouse, Ashby, Lever, Workday, etc.) plus lightweight HTTP/HTML reachability. Returns pure factual evidence per URL (canonicalUrl, reachable, statusCode, detectedProvider, sampleJobCount, sampleTitles, sampleLocations, antiBotDetected, antiBotReason, alreadyAdded, error) so you can drop dead, 404/410 or already-added URLs before calling batch_manage_job_sources.",
  parameters: json.object(
    {
      urls: json.array(
        json.string("Candidate job-board or careers-page URL."),
        "1 to 30 candidate URLs to probe concurrently.",
      ),
    },
    ["urls"],
  ),
  input: z
    .object({
      urls: z.array(z.string().trim().min(1).max(2000)).min(1).max(30),
    })
    .strict(),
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
    const results = await probeJobSources({
      urls: input.urls,
      existingSiteUrls: existingSites.map((site) => site.url),
      signal: session.signal,
    });
    rememberProbedJobSources(session.conversationId, results);
    const reachableCount = results.filter((item) => item.reachable).length;
    const alreadyAddedCount = results.filter(
      (item) => item.alreadyAdded,
    ).length;
    const unreachableCount = results.length - reachableCount;
    const summaryParts = [
      `Probed ${plural(results.length, "candidate URL")}: ${reachableCount} reachable`,
      ...(alreadyAddedCount > 0 ? [`${alreadyAddedCount} already added`] : []),
      ...(unreachableCount > 0 ? [`${unreachableCount} unreachable`] : []),
    ];
    return {
      summary: `${summaryParts.join(", ")}.`,
      data: { results },
    };
  },
});

const BatchSourceInputSchema = z
  .object({
    url: z.string().trim().min(1).max(2000),
    label: z.string().trim().min(1).max(300).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    region: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

const BatchManageJobSourcesToolInputSchema = z
  .object({
    action: z.enum(["add", "remove"]),
    sources: z.array(BatchSourceInputSchema).max(50).default([]),
    batchId: Id.optional(),
    requestSummary: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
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

export const batchManageJobSourcesTool = defineTool({
  name: "batch_manage_job_sources",
  group: "jobs",
  description:
    "Idempotently adds or removes a batch of job sites in Profile > Job sites. Call only when the person explicitly asked to find, add or remove job sites. Deduplicates against existing sites without altering them, tags added sites with assistant provenance and batchId, and attaches a reversible Added Sources card with per-site Remove and 1-click Undo batch.",
  parameters: json.object(
    {
      action: json.enumOf(
        ["add", "remove"],
        "Whether to add new job sites or remove existing ones.",
      ),
      sources: json.array(
        json.object(
          {
            url: json.string("Public http/https board or careers-page URL."),
            label: json.string(
              "Short display name (e.g. company or board name).",
            ),
            reason: json.string(
              "Short factual reason this site fits the request.",
            ),
            region: json.string(
              "Optional region or remote scope (e.g. Remote, Berlin, EU).",
            ),
          },
          ["url"],
        ),
        "Job sources to add or remove. Optional for action=remove when batchId is provided.",
      ),
      batchId: json.string(
        "Optional batch identifier. Reuse an earlier batchId to remove a whole added batch.",
      ),
      requestSummary: json.string(
        "Short summary of what the person asked for (stored as provenance).",
      ),
    },
    ["action"],
  ),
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

    const probedByKey = new Map<
      string,
      { detectedProvider: string | null; sampleJobCount: number | null }
    >();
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
      const probed = lookupProbedJobSource(session.conversationId, source.url);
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
            label: source.label?.trim() || canonical,
          });
        }
      }
      if (canonical) {
        probedByKey.set(siteComparisonKey(canonical), {
          detectedProvider,
          sampleJobCount: probed?.sampleJobCount ?? null,
        });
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
          const cached = probedByKey.get(siteComparisonKey(site.url));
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
            label: site.label,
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
          label: site.label,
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
  checkSourceTool,
  probeJobSourcesTool,
  batchManageJobSourcesTool,
];
