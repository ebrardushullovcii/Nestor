import {
  EmployerPageLocationQuoteSchema,
  JobPostingSchema,
  WorkModeListSchema,
  type JobPosting,
} from "@nestor/contracts";
import {
  buildGenericCanonicalUrl,
  buildGenericJobId,
  buildInvalidJobSample,
  describeInvalidFieldCounts,
} from "../deterministic/utils";

function trimToNull(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number") {
    return String(value);
  }

  return null;
}

function toUrlOrNull(value: unknown): string | null {
  const trimmed = trimToNull(value);
  if (!trimmed) {
    return null;
  }

  try {
    return new URL(trimmed).toString();
  } catch {
    try {
      return new URL(`https://${trimmed}`).toString();
    } catch {
      return null;
    }
  }
}

function toIsoDateTimeOrNull(value: unknown): string | null {
  const trimmed = trimToNull(value);
  if (!trimmed) {
    return null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function toHostnameOrNull(value: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function readDescriptionLineRange(
  lines: readonly string[] | undefined,
  range: unknown,
): string | null {
  if (!lines || !range || typeof range !== "object") return null;
  const { start, end } = range as Record<string, unknown>;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start ||
    end > lines.length
  ) {
    return null;
  }
  return lines.slice(start - 1, end).join("\n");
}

export function normalizeExtractedJobs(input: {
  payload: unknown;
  pageHostLabel: string;
  pageUrl: string;
  pageType: "search_results" | "job_detail";
  effectiveMaxJobs: number;
  descriptionSourceLines?: readonly string[] | undefined;
}): JobPosting[] {
  const toStr = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
    return "";
  };

  const toStringArray = (value: unknown): string[] => {
    if (Array.isArray(value)) {
      return value.flatMap((entry) => {
        const normalized = toStr(entry).trim();
        return normalized ? [normalized] : [];
      });
    }

    const normalized = toStr(value).trim();
    return normalized ? [normalized] : [];
  };

  const toWorkModeArray = (value: unknown): string[] => {
    const parsed = WorkModeListSchema.safeParse(value);
    if (!parsed.success) {
      return [];
    }
    return parsed.data;
  };

  if (
    !input.payload ||
    typeof input.payload !== "object" ||
    !Array.isArray((input.payload as { jobs?: unknown }).jobs)
  ) {
    throw new Error(
      `[AI Provider] Expected a top-level jobs array when extracting jobs from ${input.pageHostLabel}, received: ${JSON.stringify(input.payload)}`,
    );
  }

  const rawJobCandidates = (input.payload as { jobs: unknown[] }).jobs;
  const rawJobs: Array<Record<string, unknown>> = [];

  const parsedJobs: JobPosting[] = [];
  let skippedJobs = 0;
  const invalidFieldCounts = new Map<string, number>();
  const invalidSamples: string[] = [];

  for (const candidate of rawJobCandidates) {
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate)
    ) {
      rawJobs.push(candidate as Record<string, unknown>);
      continue;
    }

    skippedJobs += 1;
    invalidFieldCounts.set(
      "payload_shape",
      (invalidFieldCounts.get("payload_shape") ?? 0) + 1,
    );
    if (invalidSamples.length < 3) {
      invalidSamples.push(JSON.stringify({ invalidItem: candidate }));
    }
  }

  for (const raw of rawJobs) {
    if (parsedJobs.length >= input.effectiveMaxJobs) {
      break;
    }

    const rawSourceJobId = toStr(raw.sourceJobId);
    const rawCanonicalUrl =
      toStr(raw.canonicalUrl) || toStr(raw.url) || toStr(raw.link);
    const originalRawTitle = trimToNull(raw.title);

    const fallbackUrl = input.pageType === "job_detail" ? input.pageUrl : "";
    const derivedCanonicalUrl = buildGenericCanonicalUrl(
      rawCanonicalUrl || fallbackUrl,
      input.pageUrl,
    );
    const derivedSourceJobId =
      rawSourceJobId || buildGenericJobId(derivedCanonicalUrl);

    if (!derivedCanonicalUrl || !derivedSourceJobId) {
      skippedJobs += 1;
      invalidFieldCounts.set(
        "stable_identity",
        (invalidFieldCounts.get("stable_identity") ?? 0) + 1,
      );
      continue;
    }

    // The model reads the page and chooses the description. Resolve its
    // line numbers against the same text sent in the request.
    const rawCompany = trimToNull(raw.company);
    const responsibilities = toStringArray(raw.responsibilities);
    const minimumQualifications = toStringArray(
      raw.minimumQualifications ?? raw.requirements ?? raw.qualifications,
    );
    const preferredQualifications = toStringArray(
      raw.preferredQualifications ?? raw.preferredRequirements,
    );
    const referencedDescription = readDescriptionLineRange(
      input.descriptionSourceLines,
      raw.descriptionLineRange,
    );
    const rawDescription =
      trimToNull(referencedDescription) ?? trimToNull(toStr(raw.description));
    const employerWebsiteUrl = toUrlOrNull(raw.employerWebsiteUrl);
    const applicationUrl =
      buildGenericCanonicalUrl(
        toStr(raw.applicationUrl) || toStr(raw.applyUrl),
        input.pageUrl,
      ) || null;
    const summary = trimToNull(raw.summary);
    const description =
      rawDescription ??
      (input.pageType === "search_results" ? summary : null) ??
      "";
    const employerLocation =
      EmployerPageLocationQuoteSchema.optional().safeParse(
        raw.employerPageLocation,
      );
    const candidate = {
      ...(employerLocation.success && employerLocation.data
        ? {
            employerPageLocation: {
              ...employerLocation.data,
              pageUrl: input.pageUrl,
            },
          }
        : {}),
      ...(typeof raw.needsRenderedPage === "boolean"
        ? { needsRenderedPage: raw.needsRenderedPage }
        : {}),
      // A rejection in a shape the schema does not know (a made-up
      // category) is dropped, never the posting it is attached to.
      searchRejection: (() => {
        const rejection = JobPostingSchema.shape.searchRejection.safeParse(
          raw.searchRejection ?? null,
        );
        return rejection.success ? (rejection.data ?? null) : null;
      })(),
      // The model's answer stands; a malformed one is dropped, not the job.
      ...(() => {
        const match = JobPostingSchema.shape.requestedListingMatch.safeParse(
          raw.requestedListingMatch,
        );
        return match.success && match.data
          ? { requestedListingMatch: match.data }
          : {};
      })(),
      source: "target_site" as const,
      sourceJobId: derivedSourceJobId,
      discoveryMethod: "browser_agent" as const,
      canonicalUrl: derivedCanonicalUrl,
      applicationUrl:
        applicationUrl && applicationUrl !== derivedCanonicalUrl
          ? applicationUrl
          : null,
      title: originalRawTitle ?? "",
      company: rawCompany ?? "",
      location: trimToNull(raw.location) ?? "Location not stated",
      workMode: toWorkModeArray(raw.workMode),
      applyPath:
        raw.applyPath === "easy_apply" ||
        raw.applyPath === "external_redirect" ||
        raw.applyPath === "unknown"
          ? raw.applyPath
          : "unknown",
      easyApplyEligible: raw.easyApplyEligible === true,
      postedAt: toIsoDateTimeOrNull(raw.postedAt),
      postedAtText: trimToNull(
        raw.postedAtText ?? raw.postedLabel ?? raw.postedRelative,
      ),
      discoveredAt: new Date().toISOString(),
      salaryText: raw.salaryText ? toStr(raw.salaryText) : null,
      summary,
      description,
      keySkills: toStringArray(raw.keySkills),
      responsibilities,
      minimumQualifications,
      preferredQualifications,
      seniority: trimToNull(raw.seniority ?? raw.level),
      employmentType: trimToNull(raw.employmentType),
      department: trimToNull(raw.department),
      team: trimToNull(raw.team),
      employerWebsiteUrl,
      employerDomain: toHostnameOrNull(employerWebsiteUrl),
      benefits: toStringArray(raw.benefits),
    };

    const parsed = JobPostingSchema.safeParse(candidate);
    if (parsed.success) {
      parsedJobs.push(parsed.data);
      continue;
    }

    skippedJobs += 1;
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      const normalizedField =
        typeof field === "string" && field.length > 0 ? field : "unknown";
      invalidFieldCounts.set(
        normalizedField,
        (invalidFieldCounts.get(normalizedField) ?? 0) + 1,
      );
    }

    if (invalidSamples.length < 3) {
      invalidSamples.push(buildInvalidJobSample(candidate));
    }
  }

  if (skippedJobs > 0) {
    console.warn(
      `[AI Provider] Model returned ${rawJobCandidates.length} job candidates on ${input.pageHostLabel}; extracted ${parsedJobs.length} valid jobs and skipped ${skippedJobs} invalid jobs. Top invalid fields: ${describeInvalidFieldCounts(invalidFieldCounts)}`,
    );

    if (invalidSamples.length > 0) {
      console.warn(
        `[AI Provider] Invalid job samples: ${invalidSamples.join(" | ")}`,
      );
    }
  }

  return parsedJobs;
}
