import { z } from "zod";
import {
  JobSiteYieldMetricsQuerySchema,
  JobSiteYieldMetricsSchema,
} from "./ai-usage";
import { SourceInstructionStatusSchema } from "./base";
import type { JobDiscoveryTarget } from "./discovery";

const SiteUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  }, "Use a public http or https address without credentials.");

export const JobSiteAddedBySchema = z.enum(["user", "assistant"]);
export type JobSiteAddedBy = z.infer<typeof JobSiteAddedBySchema>;

/** A candidate profile on the job site is separate from Nestor's local Profile. */
export const JobSiteProfileReportSchema = z
  .object({
    account: z.enum(["created", "signed_in", "sign_in_needed", "not_required", "unknown"]),
    profile: z.enum(["saved", "unchanged", "partial", "unavailable", "unknown"]),
    resume: z.enum(["uploaded", "already_present", "not_uploaded", "unknown"]),
    summary: z.string().trim().min(1),
    updatedFields: z.array(z.string().trim().min(1)),
    remaining: z.array(z.string().trim().min(1)),
    /** One action only the person can take. Absent on older reports. */
    personStep: z.string().trim().min(1).nullish(),
    /** An observed reusable profile path with no private query or fragment. */
    profileUrl: SiteUrlSchema.nullable(),
  })
  .strict();
export type JobSiteProfileReport = z.infer<typeof JobSiteProfileReportSchema>;

/** A stopped or failed update retains the last reported state for review. */
export const JobSiteProfileStateSchema = z
  .object({
    status: z.enum(["running", "finished", "stopped", "failed"]),
    startedAt: z.string().datetime(),
    reportedAt: z.string().datetime().nullable(),
    /** The most recent report can also come from a job the person selected. */
    reportedDuring: z.enum(["setup", "application"]).optional(),
    /** Address selected for this report, independent of later Profile edits. */
    intendedEmail: z.string().min(1).nullish(),
    reviewedAt: z.string().datetime().nullable(),
    /** When setup first reported creating the site's account. */
    creationReportedAt: z.string().datetime().nullable().optional(),
    originalFileName: z.string().nullable(),
    report: JobSiteProfileReportSchema.nullable(),
    error: z.string().nullable(),
    /**
     * Why a failed run could not use AI: no AI account is connected, or the
     * connected one refused access. Settings is where either is fixed.
     */
    failure: z.enum(["ai_not_connected", "ai_access"]).nullish(),
  })
  .strict();
export type JobSiteProfileState = z.infer<typeof JobSiteProfileStateSchema>;

export const JobSiteSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().trim().min(1).max(300),
  url: SiteUrlSchema,
  enabled: z.boolean(),
  provider: z.string().max(100).nullable(),
  lane: z.enum(["auto", "http", "browser"]),
  health: z.enum(["unknown", "healthy", "needs_sign_in", "blocked", "failed"]),
  lastSearchedAt: z.string().nullable(),
  signInState: z.enum(["unknown", "not_required", "required", "signed_in"]),
  siteProfile: JobSiteProfileStateSchema.optional(),
  customInstructions: z.string().nullable(),
  instructionStatus: SourceInstructionStatusSchema,
  validatedInstructionId: z.string().nullable(),
  draftInstructionId: z.string().nullable(),
  lastDebugRunId: z.string().nullable(),
  lastVerifiedAt: z.string().nullable(),
  staleReason: z.string().nullable(),
  addedBy: JobSiteAddedBySchema.default("user"),
  batchId: z.string().max(200).nullable().default(null),
  addedReason: z.string().max(500).nullable().default(null),
  addedRequestSummary: z.string().max(500).nullable().default(null),
});
export type JobSite = z.infer<typeof JobSiteSchema>;
export const JobSiteRuntimeUpdateSchema = JobSiteSchema.pick({
  provider: true,
  lane: true,
  health: true,
  lastSearchedAt: true,
  signInState: true,
  instructionStatus: true,
  validatedInstructionId: true,
  draftInstructionId: true,
  lastDebugRunId: true,
  lastVerifiedAt: true,
  staleReason: true,
})
  .partial()
  .strict();
export type JobSiteRuntimeUpdate = z.input<typeof JobSiteRuntimeUpdateSchema>;

/** Runtime/source-debug configuration is built from the site row, never saved in Profile. */
export function jobSiteTarget(site: JobSite): JobDiscoveryTarget {
  return {
    id: String(site.id),
    label: site.label,
    startingUrl: site.url,
    enabled: site.enabled,
    adapterKind: "auto",
    customInstructions: site.customInstructions,
    instructionStatus: site.instructionStatus,
    validatedInstructionId: site.validatedInstructionId,
    draftInstructionId: site.draftInstructionId,
    lastDebugRunId: site.lastDebugRunId,
    lastVerifiedAt: site.lastVerifiedAt,
    staleReason: site.staleReason,
  };
}

/** Selection across pages. "All" needs no array containing every site's id. */
export const JobSiteSelectionSchema = z.union([
  z
    .object({
      all: z.literal(true),
      except: z.array(z.number().int().positive()).default([]),
    })
    .strict(),
  z.object({ ids: z.array(z.number().int().positive()) }).strict(),
]);
export type JobSiteSelection = z.infer<typeof JobSiteSelectionSchema>;

export const JobSiteListSortSchema = z.enum([
  "label",
  "spend_desc",
  "fit65_desc",
]);
export type JobSiteListSort = z.infer<typeof JobSiteListSortSchema>;

export const JobSiteListQuerySchema = z
  .object({
    text: z.string().trim().max(300).default(""),
    filter: z
      .enum(["all", "enabled", "disabled", "needs_attention", "unchecked"])
      .default("all"),
    sort: JobSiteListSortSchema.default("label"),
    selection: JobSiteSelectionSchema.optional(),
    cursor: z.string().nullable().default(null),
    limit: z.number().int().min(1).max(100).default(25),
  })
  .strict();
export type JobSiteListQuery = z.input<typeof JobSiteListQuerySchema>;

export const JobSiteCountsSchema = z.object({
  all: z.number().int().nonnegative(),
  enabled: z.number().int().nonnegative(),
  disabled: z.number().int().nonnegative(),
  needs_attention: z.number().int().nonnegative(),
  unchecked: z.number().int().nonnegative().default(0),
});
export type JobSiteCounts = z.infer<typeof JobSiteCountsSchema>;
export const JobSitePageSchema = z.object({
  rows: z.array(JobSiteSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
  selected: z.number().int().nonnegative(),
  enabledTotal: z.number().int().nonnegative(),
  counts: JobSiteCountsSchema,
});
export type JobSitePage = z.infer<typeof JobSitePageSchema>;

export const JobSiteYieldQuerySchema = JobSiteListQuerySchema.omit({
  selection: true,
}).extend({
  windowDays: JobSiteYieldMetricsQuerySchema.shape.windowDays,
  siteIds: z.array(JobSiteSchema.shape.id).optional(),
  sort: JobSiteListSortSchema.default("fit65_desc"),
  limit: JobSiteListQuerySchema.shape.limit.removeDefault().default(10),
});
export const JobSiteYieldPageSchema = JobSitePageSchema.pick({
  total: true,
  nextCursor: true,
}).extend({
  windowDays: z.number().int().positive(),
  since: z.string().datetime(),
  generatedAt: z.string().datetime(),
  rows: z.array(JobSiteSchema.extend({ metrics: JobSiteYieldMetricsSchema })),
});
export type JobSiteYieldPage = z.infer<typeof JobSiteYieldPageSchema>;

export const AddJobSitesInputSchema = z
  .object({
    text: z.string().trim().min(1).max(1_000_000),
  })
  .strict();
export type AddJobSitesInput = z.input<typeof AddJobSitesInputSchema>;
export const AddJobSitesResultSchema = z.object({
  added: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  duplicateUrls: z.array(z.string()),
  invalid: z.array(z.string()),
  firstAddedId: z.number().int().positive().nullable(),
});
export type AddJobSitesResult = z.infer<typeof AddJobSitesResultSchema>;

export const UpdateJobSiteInputSchema = JobSiteSchema.pick({
  label: true,
  url: true,
  enabled: true,
  lane: true,
  customInstructions: true,
})
  .partial()
  .extend({ id: JobSiteSchema.shape.id })
  .strict();
export type UpdateJobSiteInput = z.input<typeof UpdateJobSiteInputSchema>;

/** The same parser powers textarea feedback and the authoritative add command. */
export function canonicalJobSiteUrl(value: string): string | null {
  const candidate = /^[a-z][a-z\d+.-]*:/iu.test(value)
    ? value
    : `https://${value}`;
  try {
    const url = new URL(candidate);
    if (
      !SiteUrlSchema.safeParse(url.href).success ||
      /\s|%20|%09|%0a|%0d/iu.test(url.hostname)
    ) {
      return null;
    }
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function parseJobSiteUrls(input: string): {
  urls: string[];
  invalid: string[];
  duplicates: number;
  duplicateUrls: string[];
} {
  const urls: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  const duplicateUrls = new Set<string>();

  for (const rawValue of input.split(
    /\r?\n|,\s*(?=https?:\/\/)|,\s+(?=[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:[/:]|\s|$))/iu,
  )) {
    const value = rawValue.trim();
    if (!value) continue;
    // Addresses cannot contain literal spaces. A list entered without a
    // paste event uses the same parser as pasted input.
    if (/\s/u.test(value)) {
      const entries = value.split(/\s+/u);
      let invalidWords: string[] = [];
      const flushInvalid = () => {
        if (invalidWords.length) invalid.push(invalidWords.join(" "));
        invalidWords = [];
      };
      for (const entry of entries) {
        const address =
          /^https?:\/\//iu.test(entry) || entry.includes(".")
            ? canonicalJobSiteUrl(entry)
            : null;
        if (!address) {
          invalidWords.push(entry);
          continue;
        }
        flushInvalid();
        if (!seen.has(address)) {
          seen.add(address);
          urls.push(address);
        } else {
          duplicates++;
          duplicateUrls.add(address);
        }
      }
      flushInvalid();
      continue;
    }
    const url = canonicalJobSiteUrl(value);
    if (!url) {
      invalid.push(value);
      continue;
    }
    const key = url;
    if (seen.has(key)) {
      duplicates++;
      duplicateUrls.add(url);
      continue;
    }
    seen.add(key);
    urls.push(url);
  }

  return { urls, invalid, duplicates, duplicateUrls: [...duplicateUrls] };
}

export const SetJobSitesEnabledInputSchema = JobSiteListQuerySchema.pick({
  text: true,
  filter: true,
})
  .extend({
    selection: JobSiteSelectionSchema,
    enabled: z.boolean(),
  })
  .strict();
export type SetJobSitesEnabledInput = z.input<
  typeof SetJobSitesEnabledInputSchema
>;

export function jobSiteLabel(address: string): string {
  const url = new URL(address);
  const first = url.pathname.split("/").filter(Boolean)[0];
  const host = url.host.replace(/^www\./iu, "");
  return first
    ? `${host}/${first}`.slice(0, 300)
    : url.hostname.replace(/^www\./iu, "");
}

const TRACKING_QUERY_PARAMS = new Set([
  "ref",
  "fbclid",
  "gclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "gh_src",
]);

/**
 * Stable source-generic comparison key for deduplicating job-site URLs across
 * scheme (http/https), optional www prefix, trailing slashes, path casing, and
 * tracking query parameters.
 */
export function siteComparisonKey(value: string): string {
  const canonical = canonicalJobSiteUrl(value);
  if (!canonical) return value.trim().toLowerCase();
  const parsed = new URL(canonical);
  const host = parsed.host.toLowerCase().replace(/^www\./u, "");
  const pathname = (
    parsed.pathname.length > 1
      ? parsed.pathname.replace(/\/+$/u, "") || "/"
      : parsed.pathname
  ).toLowerCase();
  const keptParams: [string, string][] = [];
  for (const [key, val] of parsed.searchParams.entries()) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      continue;
    }
    keptParams.push([lowerKey, val]);
  }
  keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );
  const query =
    keptParams.length > 0
      ? `?${keptParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
      : "";
  return `${host}${pathname}${query}`;
}

/** Host (with any port) without a leading www, for matching a page to the
 * saved site it belongs to. Null for an address that is not a site URL. */
export function siteHostKey(value: string): string | null {
  const canonical = canonicalJobSiteUrl(value);
  return canonical
    ? new URL(canonical).host.toLowerCase().replace(/^www\./u, "")
    : null;
}

export const BatchJobSourceEntrySchema = z
  .object({
    url: z.string().trim().min(1),
    label: z.string().trim().min(1).max(300).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    region: z.string().trim().min(1).max(160).optional(),
    provider: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .strict();
export type BatchJobSourceEntry = z.infer<typeof BatchJobSourceEntrySchema>;

export const BatchManageJobSourcesInputSchema = z
  .object({
    action: z.enum(["add", "remove"]),
    sources: z.array(BatchJobSourceEntrySchema).default([]),
    batchId: z.string().trim().min(1).max(200).optional(),
    requestSummary: z.string().trim().min(1).max(500).optional(),
    addedBy: JobSiteAddedBySchema.default("assistant"),
  })
  .strict();
export type BatchManageJobSourcesInput = z.input<
  typeof BatchManageJobSourcesInputSchema
>;

export const BatchAddedJobSiteSchema = z.object({
  id: z.number().int().positive(),
  label: z.string(),
  url: z.string(),
  provider: z.string().nullable(),
  reason: z.string().nullable(),
  region: z.string().nullable(),
  addedBy: JobSiteAddedBySchema,
  batchId: z.string(),
});
export type BatchAddedJobSite = z.infer<typeof BatchAddedJobSiteSchema>;

export const BatchSkippedJobSiteSchema = z.object({
  url: z.string(),
  canonicalUrl: z.string(),
  label: z.string(),
  existingId: z.number().int().positive().nullable(),
});
export type BatchSkippedJobSite = z.infer<typeof BatchSkippedJobSiteSchema>;

export const BatchRemovedJobSiteSchema = z.object({
  id: z.number().int().positive(),
  label: z.string(),
  url: z.string(),
  batchId: z.string().nullable(),
});
export type BatchRemovedJobSite = z.infer<typeof BatchRemovedJobSiteSchema>;

export const BatchManageJobSourcesResultSchema = z.object({
  action: z.enum(["add", "remove"]),
  batchId: z.string().nullable(),
  added: z.array(BatchAddedJobSiteSchema),
  skippedDuplicates: z.array(BatchSkippedJobSiteSchema),
  removed: z.array(BatchRemovedJobSiteSchema),
  invalid: z.array(z.string()),
});
export type BatchManageJobSourcesResult = z.infer<
  typeof BatchManageJobSourcesResultSchema
>;
