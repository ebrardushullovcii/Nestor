import { z } from "zod";
import {
  parseToolArguments,
  type AgentLoopToolContext,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import {
  EmployerPageLocationQuoteSchema,
  type JobPosting,
} from "@nestor/contracts";
import { validateDataJobRejection } from "./requested-listing-verification";
import { readJsonPointer } from "./page-api-response";
import { summarizeObservedPageDates } from "../shared/observed-dates";
import type { SearchRun } from "./search-run";
import {
  addsDateEvidence,
  mergePostingDates,
  keep,
  checkpoint,
  toPosting,
  describeSave,
} from "./run-records";
import { configuredRecencyWindowDays } from "./first-page";
import { deferredSchema } from "./extract-page-jobs";
import { jobKey } from "../shared/known-postings";

export const postingTextListProperty = {
  type: "array",
  items: { type: "string", minLength: 1, pattern: "\\S" },
};

const postingTextList = z.array(z.string().trim().min(1)).default([]);

export function createDataJobSchema(run: SearchRun) {
  return z
    .object({
      canonicalUrl: z.string().url(),
      title: z.string().trim().min(1),
      company: z.string().trim().min(1),
      location: z.string().trim().min(1),
      description: z
        .union([
          z.string(),
          z
            .object({ id: z.string(), pointer: z.string() })
            .transform((ref, ctx) => {
              const value = readJsonPointer(
                run.apiJson.get(ref.id),
                ref.pointer,
              );
              if (typeof value === "string") return value;
              ctx.addIssue({
                code: "custom",
                message:
                  "The description reference must point to a JSON string in a read_page_api snapshot.",
              });
              return z.NEVER;
            }),
        ])
        .pipe(z.string().trim().min(1)),
      fullPostingText: z.boolean(),
      applicationUrl: z.string().url().nullable().optional(),
      workMode: z
        .array(z.enum(["remote", "hybrid", "onsite", "flexible"]))
        .optional(),
      sourceJobId: z.string().trim().min(1).nullable().optional(),
      salaryText: z.string().trim().min(1).nullable().optional(),
      keySkills: postingTextList,
      responsibilities: postingTextList,
      minimumQualifications: postingTextList,
      preferredQualifications: postingTextList,
      benefits: postingTextList,
      postedAt: z.string().datetime().nullable().optional(),
      postedAtText: z.string().trim().min(1).nullish(),
      closedReason: z.string().trim().min(1).optional(),
      rejection: z
        .object({
          category: run.rejectionCategories.schema,
          reason: z.string().trim().min(1),
          exclusionKind: z
            .enum(["duplicate", "cooldown", "language"])
            .optional(),
        })
        .optional(),
      employerPageLocation: EmployerPageLocationQuoteSchema.extend({
        apiUrl: z.string().optional(),
      }).optional(),
      requestedListingMatch: z
        .object({ same: z.boolean(), reason: z.string().trim().min(1) })
        .optional(),
    })
    .superRefine((entry, ctx) =>
      validateDataJobRejection(entry, run.isPreWriterVerification, ctx),
    );
}

/** Saves each posting, or corrects the one already saved. */
export async function saveJobsFromData(
  run: SearchRun,
  raw: string,
  context: AgentLoopToolContext,
  dataJobSchema: ReturnType<typeof createDataJobSchema>,
): Promise<AgentLoopToolOutcome> {
  context.signal?.throwIfAborted();
  const parsed = z
    .object({
      jobs: z.array(dataJobSchema),
      remainingWork: z.array(z.string()).optional(),
      deferredWork: deferredSchema,
    })
    .safeParse(parseToolArguments(raw));
  if (!parsed.success) return { kind: "ok", content: parsed.error.message };
  const added: JobPosting[] = [];
  for (const {
    closedReason,
    rejection,
    fullPostingText,
    employerPageLocation,
    ...facts
  } of parsed.data.jobs) {
    const searchRejection =
      rejection ??
      (closedReason
        ? { category: "closed" as const, reason: closedReason }
        : undefined);
    const posting = toPosting(run, {
      ...facts,
      sourceJobId: facts.sourceJobId ?? facts.canonicalUrl,
      workMode: facts.workMode ?? [],
      salaryText: facts.salaryText ?? null,
      postedAt: facts.postedAt ?? null,
      postedAtText: facts.postedAtText ?? null,
      applicationUrl: facts.applicationUrl ?? null,
      summary: null,
      applyPath: "unknown",
      easyApplyEligible: false,
      ...(searchRejection ? { searchRejection } : {}),
    });
    if (!posting)
      return {
        kind: "ok",
        content:
          "The listing did not match the posting schema. Correct its fields and try again.",
      };
    const observedUrl = run.pageTools.state.observation?.url;
    posting.producingPageUrl = observedUrl ?? facts.canonicalUrl;
    if (run.isPreWriterVerification && employerPageLocation) {
      const { apiUrl, ...quote } = employerPageLocation;
      const pageUrl = apiUrl
        ? run.lastReadMovementByUrl.has(apiUrl)
          ? apiUrl
          : undefined
        : observedUrl;
      if (pageUrl) posting.employerPageLocation = { ...quote, pageUrl };
    }
    // A card saved from data is not a read posting: it stays unread, so
    // the listing read opens its own URL before the posting is judged.
    if (fullPostingText)
      posting.listingDetailFetch = {
        attemptedAt: run.now().toISOString(),
        outcome: "enriched",
        method: "page_text",
        detail:
          "The model supplied this listing's complete text from read data.",
      };
    else posting.detailQuality = "card_only";
    const key = jobKey(posting);
    const existing = run.known.has(key)
      ? run.collected.findIndex((job) => jobKey(job) === key)
      : -1;
    const previous = existing >= 0 ? run.collected[existing] : undefined;
    // A non-authoritative card-only repeat keeps an earlier explicit
    // rejection; a live full posting read without a rejection clears a
    // stale rejection so the posting becomes open.
    const preservePreviousRejection =
      !fullPostingText &&
      Boolean(previous?.searchRejection) &&
      !posting.searchRejection;
    const nextPosting: JobPosting = {
      ...posting,
      ...(preservePreviousRejection && previous?.searchRejection
        ? { searchRejection: previous.searchRejection }
        : {}),
      ...(previous?.requestedListingMatch && !posting.requestedListingMatch
        ? { requestedListingMatch: previous.requestedListingMatch }
        : {}),
    };
    const clearedRejection =
      fullPostingText &&
      Boolean(previous?.searchRejection) &&
      !posting.searchRejection;
    if (clearedRejection) run.explicitRejectionKeys.delete(key);
    else if (
      nextPosting.searchRejection &&
      (fullPostingText || Boolean(run.config.requestedListing))
    ) {
      run.explicitRejectionKeys.add(key);
    }
    const replace =
      existing >= 0 &&
      (run.pendingMechanical.delete(key) ||
        (fullPostingText &&
          previous?.listingDetailFetch?.outcome !== "enriched") ||
        clearedRejection ||
        (posting.employerPageLocation &&
          JSON.stringify(previous?.employerPageLocation) !==
            JSON.stringify(posting.employerPageLocation)) ||
        (searchRejection &&
          JSON.stringify(previous?.searchRejection ?? null) !==
            JSON.stringify(searchRejection)) ||
        (posting.requestedListingMatch &&
          JSON.stringify(previous?.requestedListingMatch ?? null) !==
            JSON.stringify(posting.requestedListingMatch)));
    if (previous && (replace || addsDateEvidence(previous, nextPosting))) {
      const updated = mergePostingDates(
        previous,
        nextPosting,
        replace ? nextPosting : previous,
      );
      if (run.config.requestedListing) {
        run.collected.splice(existing, 1);
        run.collected.push(updated);
      } else {
        run.collected[existing] = updated;
      }
      run.decisionRevision += 1;
      added.push(updated);
    } else if (keep(run, nextPosting)) added.push(nextPosting);
  }
  const updatedWork = run.config.inventoryOnly && parsed.data.remainingWork;
  if (updatedWork) run.remainingWork = updatedWork;
  const updatedDeferred = run.config.inventoryOnly && parsed.data.deferredWork;
  if (updatedDeferred) run.deferredWork = updatedDeferred;
  if (added.length || updatedWork || updatedDeferred) await checkpoint(run);
  const observedDateSummary = !run.isSourceCheck
    ? summarizeObservedPageDates(
        parsed.data.jobs,
        configuredRecencyWindowDays(run.config),
        run.now(),
      )
    : null;
  const paginationProgressNote =
    !run.isSourceCheck && !run.config.requestedListing
      ? run.paginationProgress.recordPage({
          observedListings: parsed.data.jobs,
          addedCount: added.filter((job) => !job.searchRejection).length,
          referenceDate: run.now(),
        })
      : null;
  return {
    kind: "ok",
    content: [
      describeSave(run, added, parsed.data.jobs.length),
      observedDateSummary,
      paginationProgressNote,
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
    progress: added.length > 0,
  };
}
