import { z } from "zod";
import { ListingRejectionCategorySchema } from "@nestor/contracts";
import { buildSharedEligibilityGuidance } from "../shared-eligibility";
import type { AgentConfig } from "../types";
import {
  LISTING_INDEX_GUIDANCE,
  wherePersonCanWork,
} from "./job-search-prompts";
import { postingUrlKey } from "./known-listings";

export const employerLocationQuoteProperty = {
  type: "object",
  additionalProperties: false,
  required: ["quote"],
  description:
    "For a matching vacancy, copy the employer's exact hiring location or residence/work authorization rule, including a header or metadata, whether eligible or rejected. Omit if absent. Never quote a third-party board, stored facts or your own explanation.",
  properties: {
    quote: { type: "string", minLength: 1 },
    location: {
      type: "string",
      minLength: 1,
      description: "Optional concise location label.",
    },
  },
};

export const VERIFICATION_REJECTION_CATEGORIES = [
  "closed",
  "place",
  "not_a_listing",
  "person_exclusion",
  "unreadable",
] as const;

export const VerificationRejectionCategorySchema = z.enum(
  VERIFICATION_REJECTION_CATEGORIES,
);

export type ListingRejectionDecision = {
  category: ReturnType<typeof ListingRejectionCategorySchema.parse>;
  reason: string;
  exclusionKind?: "duplicate" | "cooldown" | "language" | undefined;
};

export function requestedListingRejectionSchema(verifyEligibility: boolean) {
  return verifyEligibility
    ? {
        options: [...VERIFICATION_REJECTION_CATEGORIES],
        schema: VerificationRejectionCategorySchema,
      }
    : {
        options: ListingRejectionCategorySchema.options,
        schema: ListingRejectionCategorySchema,
      };
}

export function buildRequestedListingSelectionContextObject(
  config: AgentConfig,
  pageDecisions: ReadonlyArray<{
    url: string;
    category: string;
    reason: string;
  }>,
  today?: string,
): Record<string, unknown> {
  const requested = config.requestedListing!;
  const requestedListing = {
    url: requested.url,
    title: requested.title,
    text: requested.text,
  };
  if (requested.verifyEligibility) {
    const conflictRule =
      requested.eligibilityConflictPolicy === "always_apply" ||
      requested.eligibilityConflictPolicy === "ask_once"
        ? `${
            requested.eligibilityConflictPolicy === "always_apply"
              ? "The person explicitly selected this job and authorized applying with their real, accurate details even if the posting states a location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
              : "The person explicitly selected this job and chose to be asked once, during Apply, about any location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
          } Do NOT reject with category 'place' or for required spoken/written language under 'person_exclusion' — retain the posting (still record employerPageLocation if observed) so Apply can open the form and answer honestly. Still reject ONLY for 'closed', 'not_a_listing', already-submitted duplicate (exclusionKind: 'duplicate'), or active employer cooldown/cap (exclusionKind: 'cooldown').`
        : "Return searchRejection ONLY for hard unavailability or ineligibility: 'closed' ONLY when the posting itself is proven closed, expired, filled, or removed; 'place' when the posting is live/open but excludes this candidate by an explicit country, region, physical-residence, or work-authorization restriction; 'not_a_listing' for a waitlist, closed intake, or talent pool; 'person_exclusion' when this exact posting/requisition was already submitted per recorded send-ledger/company history (exclusionKind: 'duplicate'; do not reject a distinct requisition solely because it shares a title), an active employer cooldown or application cap applies when comparing dated history against today (exclusionKind: 'cooldown'), or the posting requires a spoken/written language above the candidate's recorded proficiency in person.spokenLanguages/savedAnswers (exclusionKind: 'language'; a language they have not listed is unknown, never a rejection); 'unreadable' when the live posting cannot be loaded or verified. Never use 'closed' for a live/open region-restricted posting. A low fit score, ordinary role fit, skill gaps, salary, preferences, or location ambiguity (such as 'Remote' without an explicit exclusion) is NEVER an eligibility conflict — do not reject for those.";
    return {
      ...(today ? { today } : {}),
      purpose: `Include employerPageLocation: {quote, location?} on the job. ${employerLocationQuoteProperty.description} Verify whether the requested vacancy is currently open and eligible for this candidate before a tailored resume is written. Keep its identity through redirects and extract the full posting text, published location metadata (including header/sidebar/multi-location lists and remote country limits), and any real applicationUrl (never a login, account, error, or blog/article URL). Check explicit hiring-country, region, physical-residence, work-authorization, explicit required spoken/written language, and application-cooldown/duplicate rules on the live employer page against person, sourceInstructions, eligibilityGuidance, and today's UTC date (today). ${conflictRule} ${LISTING_INDEX_GUIDANCE}`,
      person: wherePersonCanWork(config),
      eligibilityGuidance: buildSharedEligibilityGuidance(),
      sourceInstructions: config.promptContext.siteInstructions ?? [],
      requestedListing,
      ...(pageDecisions.length > 0 ? { pageDecisions } : {}),
    };
  }
  return {
    purpose: `Read the requested vacancy and keep its identity through redirects. Never record a non-posting login, account, error, or blog/article URL as applicationUrl or canonicalUrl; return applicationUrl=null when no real application entry is observed. Do not assess fit. ${LISTING_INDEX_GUIDANCE}`,
    sourceInstructions: config.promptContext.siteInstructions ?? [],
    requestedListing,
  };
}

export function resolveExtractRejectionKey(input: {
  canonicalUrl?: string | null | undefined;
  applicationUrl?: string | null | undefined;
  requestedListingSame?: boolean | undefined;
  requestedListingUrl?: string | undefined;
  observationUrl?: string | null | undefined;
  pageType: "search_results" | "job_detail";
  rejections: ReadonlyMap<string, ListingRejectionDecision>;
}): string | undefined {
  const candidateKeys = [
    postingUrlKey(input.canonicalUrl ?? ""),
    ...(input.requestedListingUrl &&
    input.pageType === "job_detail" &&
    input.requestedListingSame === true
      ? [
          input.applicationUrl ? postingUrlKey(input.applicationUrl) : "",
          postingUrlKey(input.requestedListingUrl),
          input.observationUrl ? postingUrlKey(input.observationUrl) : "",
        ]
      : []),
  ].filter(Boolean);
  return candidateKeys.find((candidateKey) =>
    input.rejections.has(candidateKey),
  );
}

export function applyExtractedSearchRejection<
  T extends { searchRejection?: ListingRejectionDecision | null | undefined },
>(
  partial: T,
  decision: ListingRejectionDecision | undefined,
  verifyEligibility: boolean,
): T {
  if (decision) {
    return { ...partial, searchRejection: decision };
  }
  if (
    partial.searchRejection &&
    verifyEligibility &&
    !VerificationRejectionCategorySchema.safeParse(
      partial.searchRejection.category,
    ).success
  ) {
    return { ...partial, searchRejection: null };
  }
  return partial;
}

export function validateDataJobRejection(
  entry: {
    closedReason?: string | undefined;
    rejection?: { category: string; reason: string } | undefined;
  },
  verifyEligibility: boolean,
  ctx: z.RefinementCtx,
): void {
  if (entry.closedReason && verifyEligibility) {
    ctx.addIssue({
      code: "custom",
      path: ["closedReason"],
      message:
        "Use rejection: { category, reason } instead of closedReason ('closed' only when the posting itself is closed, expired, filled, or removed; 'place' for a live/open posting with an explicit country, region, physical-residence, or work-authorization restriction; 'not_a_listing' for a waitlist or talent pool; 'person_exclusion' for an already-submitted same posting, active employer cooldown/cap, or explicit required spoken/written language above the candidate's recorded proficiency (an unlisted language is unknown, never a rejection); 'unreadable' if the live page cannot be loaded or verified).",
    });
    return;
  }
  if (
    entry.closedReason &&
    entry.rejection &&
    entry.rejection.category !== "closed"
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["closedReason"],
      message: `Do not pass closedReason alongside rejection.category '${entry.rejection.category}'. Use rejection alone for open ineligible, waitlisted, cooldown-excluded, or unreadable postings, and use rejection.category 'closed' (or closedReason alone) only when the posting itself is closed, expired, filled, or removed.`,
    });
  }
}

export function buildFallbackRejectedRequestedPosting(
  requestedListing: { url: string; title: string; text: string },
  decision: ListingRejectionDecision,
) {
  return {
    canonicalUrl: requestedListing.url,
    sourceJobId: requestedListing.url,
    title: requestedListing.title,
    company: "Company not stated",
    location: "Location not stated",
    description: requestedListing.text.trim() || requestedListing.title,
    workMode: [] as Array<"remote" | "hybrid" | "onsite" | "flexible">,
    salaryText: null,
    postedAt: null,
    applicationUrl: null,
    summary: null,
    applyPath: "unknown" as const,
    easyApplyEligible: false,
    keySkills: [] as string[],
    searchRejection: decision,
  };
}
