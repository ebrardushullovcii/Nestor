import { z } from "zod";
import { ListingRejectionCategorySchema } from "@nestor/contracts";
import { buildSharedEligibilityGuidance } from "../../shared-eligibility";
import type { AgentConfig } from "../../types";
import { LISTING_INDEX_GUIDANCE } from "./prompts";
import { postingUrlKey } from "../shared/known-postings";
import {
  COUNTRY_SCOPE_GUIDANCE,
  PRE_WRITER_AVAILABILITY,
  preWriterConflictRule,
} from "../shared/person-eligibility";
import { wherePersonCanWork } from "./prompt-parts";

export const employerLocationQuoteProperty = {
  type: "object",
  additionalProperties: false,
  required: ["quote"],
  description:
    "For a matching vacancy, copy the employer's exact hiring location or residence/work authorization rule, including a header or metadata, whether eligible or rejected. Omit if absent. Never quote a third-party board, stored facts or your own explanation. Include eligibilityNote for any conflict or unresolved restriction, including retained jobs.",
  properties: {
    quote: { type: "string", minLength: 1 },
    eligibilityNote: {
      type: "string",
      minLength: 1,
      description:
        "For a conflict or uncertainty, give one short sentence addressed to the person comparing the employer requirement with their situation. Example: You live in Kosovo and this job requires current UK residence. No field names, codes or assumptions. Omit when compatible.",
    },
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
    const conflictRule = preWriterConflictRule(
      requested.eligibilityConflictPolicy,
    );
    return {
      ...(today ? { today } : {}),
      purpose: `Include employerPageLocation: {quote, location?, eligibilityNote?} on the job. ${employerLocationQuoteProperty.description} Verify whether the requested vacancy is currently open and eligible for this candidate before a tailored resume is written. Keep its identity through redirects and extract the full posting text, published location metadata (including header/sidebar/multi-location lists and remote country limits), and any real applicationUrl (never a login, account, error, or blog/article URL). Check explicit hiring-country, region, physical-residence, work-authorization, explicit required spoken/written language, and application-cooldown/duplicate rules on the live employer page against person, sourceInstructions, eligibilityGuidance, and today's UTC date (today). ${PRE_WRITER_AVAILABILITY} ${conflictRule} ${LISTING_INDEX_GUIDANCE}`,
      person: wherePersonCanWork(config),
      eligibilityGuidance: [
        buildSharedEligibilityGuidance(),
        COUNTRY_SCOPE_GUIDANCE,
      ].join(" "),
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
        "Use rejection: { category, reason } instead of closedReason. Follow the eligibility policy for this job. Only closed, expired, filled or removed vacancies are closed.",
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
