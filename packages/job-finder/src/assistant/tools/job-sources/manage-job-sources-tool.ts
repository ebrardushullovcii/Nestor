import { readAllExistingSites } from "./existing-job-sites";

import { lookupProbedJobSource } from "./job-source-probe";
import {
  detectProviderKeyForUrl,
  providerBoardKeyForUrl,
} from "../../../job-sites/probing/source-probe-address";

import {
  BatchJobSourceEntrySchema,
  BatchManageJobSourcesInputSchema,
  jobSiteLabel,
  canonicalJobSiteUrl,
  type AssistantAddedSourceItem,
  type AssistantMessagePart,
  type BatchSkippedJobSite,
  type BatchManageJobSourcesResult,
} from "@nestor/contracts";

import { z } from "zod";

import { assistantToolParameters } from "../../actions/command-tools";

import {
  AssistantToolError,
  defineTool,
  type AssistantHandleStore,
} from "../../turns/tool-kit";

import { plural } from "../job-and-tool-display";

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

export const batchManageJobSourcesTool = defineTool({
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
      rememberExistingBoards(seenBoardKeys, existingSites);
    }

    const enrichedSources = enrichSources(
      input,
      session.handles,
      seenBoardKeys,
      preSkippedProviderDuplicates,
    );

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
      const { allSkippedDuplicates, addedItems, summary } =
        describeAddedSources(
          result,
          preSkippedProviderDuplicates,
          session.handles,
        );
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

      return addedSourcesResult(
        { ...result, batchId },
        {
          addedItems,
          allSkippedDuplicates,
          summary,
          receiptId,
          requestSummary: input.requestSummary,
        },
      );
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

    return removedSourcesResult(result, removeSummary, receiptId, parts);
  },
});

type BatchSourcesInput = z.output<typeof BatchManageJobSourcesToolInputSchema>;
type SeenBoardKeys = Map<string, { id: number | null; label: string }>;

function enrichSources(
  input: BatchSourcesInput,
  handles: AssistantHandleStore,
  seenBoardKeys: SeenBoardKeys,
  preSkippedProviderDuplicates: BatchSkippedJobSite[],
) {
  return input.sources.flatMap((source) => {
    const probed = lookupProbedJobSource(handles, source.url);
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
}

function describeAddedSources(
  result: BatchManageJobSourcesResult,
  preSkippedProviderDuplicates: BatchSkippedJobSite[],
  handles: AssistantHandleStore,
) {
  const allSkippedDuplicates = [
    ...preSkippedProviderDuplicates,
    ...result.skippedDuplicates,
  ];
  const addedItems: AssistantAddedSourceItem[] = result.added.map((site) => {
    const cached = lookupProbedJobSource(handles, site.url);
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
  });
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

  return { allSkippedDuplicates, addedItems, summary };
}

function addedSourcesResult(
  result: BatchManageJobSourcesResult & { batchId: string },
  {
    allSkippedDuplicates,
    addedItems,
    summary,
    receiptId,
    requestSummary,
  }: {
    allSkippedDuplicates: BatchSkippedJobSite[];
    addedItems: AssistantAddedSourceItem[];
    summary: string;
    receiptId: string | null;
    requestSummary: BatchSourcesInput["requestSummary"];
  },
) {
  const { batchId } = result;
  const parts: AssistantMessagePart[] =
    addedItems.length > 0 || allSkippedDuplicates.length > 0
      ? [
          {
            type: "added_sources",
            batchId,
            receiptId,
            summary,
            requestSummary: requestSummary ?? null,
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

function removedSourcesResult(
  result: BatchManageJobSourcesResult,
  removeSummary: string,
  receiptId: string | null,
  parts: AssistantMessagePart[],
) {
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
}

function rememberExistingBoards(
  seenBoardKeys: SeenBoardKeys,
  existingSites: Awaited<ReturnType<typeof readAllExistingSites>>,
) {
  for (const site of existingSites) {
    const boardKey = providerBoardKeyForUrl(site.url);
    if (boardKey && !seenBoardKeys.has(boardKey)) {
      seenBoardKeys.set(boardKey, { id: site.id, label: site.label });
    }
  }
}
