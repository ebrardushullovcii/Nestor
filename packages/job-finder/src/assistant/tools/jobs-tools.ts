import { readAllExistingSites } from "./existing-job-sites";

import { probeJobSourcesTool, lookupProbedJobSource } from "./job-source-probe";
import {
  detectProviderKeyForUrl,
  providerBoardKeyForUrl,
} from "../../job-sites/source-probe-address";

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
} from "@nestor/contracts";

import { z } from "zod";

import { assistantToolParameters } from "../command-tools";

import { AssistantToolError, defineTool, json } from "../tool-kit";

import { plural } from "./format";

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
