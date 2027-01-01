import { verificationIsPrivate } from "@nestor/core/run-trace";
import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import { employerLocationQuoteProperty } from "../requested-listing-verification";
import { createSearchCatalogTools } from "../job-search-catalog-tools";
import {
  formatKnownStatusLabel,
  onlyNewJobs,
  postingUrlKey,
} from "../known-listings";
import type { SearchRun } from "./search-run";
import {
  jobKey,
  mechanicallyPending,
  savedCount,
  keep,
  withBotCheckHandoff,
  checkpoint,
} from "./run-records";
import { extractPageJobs } from "./extract-page-jobs";
import { createPageApiTool, createPageReadTool } from "./page-api-tools";
import {
  remainingWorkProperty,
  deferredWorkProperty,
  createFinishSearchTool,
} from "./finish-search";
import { createSaveJobsFromDataTool } from "./save-from-data-tool";

/** Reads the postings on the open page and saves the suitable ones. */
function createExtractJobsTool(run: SearchRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "extract_jobs",
        description: run.isSourceCheck
          ? "Read postings on the current page and record structured posting samples to verify that the site guidance supports extraction. Include each posting's own URL and visible facts."
          : run.config.inventoryOnly
            ? "Read the vacancy cards on this page, including off-screen items. Return observed URLs and facts. Record clearly unreachable or closed postings as rejections; never reject an open live posting solely for posting age (preserve postedAt as a fact). Leave uncertain cases and full fit scoring to the later listing read."
            : run.isPreWriterVerification
              ? `Verify the requested vacancy, its full description, published location metadata and application link. Use rejected only as follows. ${run.verificationRules}`
              : run.config.requestedListing
                ? "Read the requested vacancy on this page, including its full description, facts and application link. Use any observed link to the actual requested posting. If the listing is unavailable or the card represents a distinct sub-index, report that outcome using the listing-read instructions."
                : "Read every job posting on the current page and save the suitable ones. Supply rejected listing URLs with a reason category and a plain reason for every listing you ruled out; those decisions are recorded, not saved as matches. Tells you what was saved, rejected and already known.",
        parameters: {
          type: "object",
          properties: {
            ...(run.config.inventoryOnly
              ? {
                  remainingWork: remainingWorkProperty,
                  deferredWork: deferredWorkProperty,
                }
              : {}),
            pageType: {
              type: "string",
              enum: ["search_results", "job_detail"],
              description: "What this page is.",
            },
            maxJobs: {
              type: "number",
              description: "Requested extraction batch size. Default 20.",
            },
            ...(run.isPreWriterVerification
              ? { employerPageLocation: employerLocationQuoteProperty }
              : {}),
            rejected: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  url: {
                    type: "string",
                    description: "The listing's own URL shown on this page.",
                  },
                  category: {
                    type: "string",
                    enum: run.rejectionCategories.options,
                  },
                  reason: { type: "string" },
                  exclusionKind: {
                    type: "string",
                    enum: ["duplicate", "cooldown", "language"],
                  },
                },
                required: ["url", "category", "reason"],
              },
            },
          },
          required: ["pageType"],
        },
      },
    },
    execute: (raw, context) => extractPageJobs(run, raw, context),
  };
}

/** What this search has saved so far. */
function createSavedJobsTool(run: SearchRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "saved_jobs",
        description:
          "List the jobs saved in this run: title, company, and address. Ask before reopening a posting or when deciding whether a page still has anything new.",
        parameters: {
          type: "object",
          properties: {
            limit: {
              type: "number",
              description: "How many, newest first. Default 40.",
            },
          },
        },
      },
    },
    execute: (raw) => {
      const requested = parseToolArguments(raw).limit;
      const limit =
        typeof requested === "number" ? Math.max(1, Math.floor(requested)) : 40;
      const listed = run.collected
        .filter((job) => !mechanicallyPending(run, job) && !job.searchRejection)
        .slice(-limit)
        .reverse();
      return Promise.resolve({
        kind: "ok" as const,
        content:
          listed.length === 0
            ? "Nothing saved yet."
            : [
                `${savedCount(run)} saved. Newest first:`,
                ...listed.map(
                  (job) =>
                    `- ${job.title} — ${job.company} (${job.location}) ${job.canonicalUrl}`,
                ),
              ].join("\n"),
      });
    },
  };
}

/** The links of the open page, with what is already known about each. */
function createListLinksTool(run: SearchRun): AgentLoopTool {
  return {
    definition: {
      type: "function" as const,
      function: {
        name: "list_links",
        description:
          "List the current page's links, including links below the visible excerpt. This is page evidence, not a job classifier: decide which links are postings or pagination yourself.",
        parameters: {
          type: "object" as const,
          properties: {
            offset: {
              type: "number",
              description:
                "Default 0. Returns up to 100 links; continue at nextOffset.",
            },
          },
        },
      },
    },
    execute: async (raw: string) => {
      const args = parseToolArguments(raw);
      const offset =
        typeof args.offset === "number" && Number.isFinite(args.offset)
          ? Math.max(0, Math.floor(args.offset))
          : 0;
      const view = await run.pageTools.observe();
      const links = view.links.slice(offset, offset + 100);
      const key = JSON.stringify(links);
      const progress = links.length > 0 && !run.seenLinkReads.has(key);
      run.seenLinkReads.add(key);
      const annotated = run.knownViewAnnotations.get(view);
      return {
        kind: "ok" as const,
        progress,
        content: JSON.stringify({
          url: view.url,
          total: view.links.length,
          nextOffset:
            offset + links.length < view.links.length
              ? offset + links.length
              : null,
          ...(annotated?.summaryLine
            ? { knownCoverage: annotated.summaryLine }
            : {}),
          links: links.map(({ ref, label, href }) => {
            const status =
              href && annotated?.linkStatuses.get(postingUrlKey(href));
            return {
              ref,
              label,
              href,
              ...(status
                ? { knownStatus: formatKnownStatusLabel(status) }
                : {}),
            };
          }),
        }),
      };
    },
  };
}

/** Every tool the model has while it searches a site, in the order it sees them. */
export function createSearchTools(
  run: SearchRun,
  catalogTools: readonly AgentLoopTool[],
): AgentLoopTool[] {
  const autofill = run.pageTools.tools.find(
    (tool) => tool.definition.function.name === "fill_saved_credentials",
  )!;
  return [
    ...run.pageTools.tools.map((tool) => {
      if (!["observe", "read_text"].includes(tool.definition.function.name))
        return withBotCheckHandoff(run, tool);
      return withBotCheckHandoff(run, createPageReadTool(run, tool));
    }),
    createListLinksTool(run),
    withBotCheckHandoff(run, {
      ...run.pageTools.tools.find(
        (tool) => tool.definition.function.name === "click",
      )!,
      definition: {
        type: "function" as const,
        function: {
          name: "next_page",
          description:
            "Press the forward page or Load more control you chose from the current view. Supply its exact ref; never invent a page URL. Returns the next view, or explains if the control did not change the page. Read its listings before advancing again.",
          parameters: {
            type: "object" as const,
            properties: { ref: { type: "string" } },
            required: ["ref"],
          },
        },
      },
    }),
    ...catalogTools,
    withBotCheckHandoff(run, createExtractJobsTool(run)),
    createSavedJobsTool(run),
    withBotCheckHandoff(run, createPageApiTool(run)),
    createSaveJobsFromDataTool(run),
    withBotCheckHandoff(run, {
      ...autofill,
      definition: {
        type: "function",
        function: {
          ...autofill.definition.function,
          name: "prepare_saved_sign_in",
          description:
            "Alias for fill_saved_credentials. Both perform the same autofill attempt. " +
            autofill.definition.function.description,
        },
      },
    }),
    createFinishSearchTool(run),
  ];
}

// These tools report progress only for rows/details not previously read.
// Page movement tools also report progress, but a new URL alone does not
// prove that duplicate-only pagination found anything new.
const unreadContentToolNames = new Set([
  "list_catalog_jobs",
  "read_catalog_job",
  "list_links",
]);

/** Says for each tool call whether the search got anywhere with it. */
export function reportProgress(
  run: SearchRun,
  tool: AgentLoopTool,
): AgentLoopTool {
  return {
    ...tool,
    execute: async (raw, context) => {
      const savedBefore = run.collected.length;
      const revisionBefore = run.checkpointRevision;
      const urlBefore = run.pageTools.state.observation?.url;
      const contentBefore = run.pageContentRevision;
      const readsBefore = run.readContentRevision;
      const decisionsBefore = run.decisionRevision;
      const outcome = await tool.execute(raw, context);
      const urlAfter = run.pageTools.state.observation?.url;
      if (
        run.config.inventoryOnly &&
        urlAfter &&
        urlAfter !== urlBefore &&
        /^https?:/iu.test(urlAfter) &&
        !verificationIsPrivate() &&
        run.checkpointRevision === revisionBefore
      )
        await checkpoint(run);
      if (outcome.kind !== "ok") return outcome;
      const savedNewJobs = run.collected.length > savedBefore;
      const readUnreadContent =
        outcome.progress === true &&
        unreadContentToolNames.has(tool.definition.function.name);
      const madeProgress =
        savedNewJobs ||
        readUnreadContent ||
        run.pageContentRevision > contentBefore ||
        run.readContentRevision > readsBefore ||
        run.decisionRevision > decisionsBefore;
      // Progress feeds activity reporting; the model decides whether
      // repeating this evidence is useful.
      return { ...outcome, progress: madeProgress };
    },
  };
}

/** The tools over the site's own public feed, when it has one. */
export async function createCatalogTools(run: SearchRun) {
  const sourceCatalog = run.config.sourceCatalog
    ? await onlyNewJobs(
        run.config.sourceCatalog,
        run.isSourceCheck ? undefined : run.config.lookupKnownUrls,
      )
    : undefined;
  const catalogTools = sourceCatalog
    ? createSearchCatalogTools({
        jobs: sourceCatalog,
        keep: (...args) => keep(run, ...args),
        checkpoint: (...args) => checkpoint(run, ...args),
        onInspect: (job) => run.inspectedCatalog.set(jobKey(job), job),
      })
    : [];
  return { sourceCatalog, catalogTools };
}
