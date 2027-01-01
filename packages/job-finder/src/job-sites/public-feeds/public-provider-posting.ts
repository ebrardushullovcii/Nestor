import {
  type JobPosting,
  type JobDiscoveryTarget,
  type SourceInstructionArtifact,
  type JobSource,
  type SourceIntelligenceArtifact,
  JobPostingSchema,
} from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import { tryParseUrl } from "../route-evidence/source-observed-urls";
import type { NormalizedPublicApiJobRecord } from "./public-provider-payload";

function htmlToText(value: string | null | undefined): string {
  if (!value) {
    return "";
  }

  // Public providers can return escaped HTML. Decode it before removing
  // markup and before truncating summaries, or a summary contains only tags.
  let decoded = value;
  for (let pass = 0; pass < 2; pass += 1) {
    decoded = decoded
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'")
      .replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, code: string) => {
        const point = code.toLowerCase().startsWith("x")
          ? Number.parseInt(code.slice(1), 16)
          : Number.parseInt(code, 10);
        return point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : entity;
      });
  }

  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|ul|ol|h[1-6])\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeProviderDateTime(
  value: string | number | null | undefined,
): string | null {
  if (!value) {
    return null;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return null;
    }

    const numericDate = new Date(value);
    return Number.isNaN(numericDate.getTime())
      ? null
      : numericDate.toISOString();
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^-?\d+$/.test(trimmed)) {
    const numericValue = Number(trimmed);
    if (!Number.isFinite(numericValue)) {
      return null;
    }

    const numericDate = new Date(numericValue);
    return Number.isNaN(numericDate.getTime())
      ? null
      : numericDate.toISOString();
  }

  const parsedAt = Date.parse(trimmed);
  if (Number.isNaN(parsedAt)) {
    return null;
  }

  const parsedDate = new Date(parsedAt);
  return Number.isNaN(parsedDate.getTime()) ? null : parsedDate.toISOString();
}

function inferWorkModes(
  location: string | null | undefined,
): JobPosting["workMode"] {
  const normalized = normalizeText(location ?? "");
  if (!normalized) {
    return [];
  }
  if (normalized.includes("remote")) {
    return ["remote"];
  }
  if (normalized.includes("hybrid")) {
    return ["hybrid"];
  }
  if (
    /\bon[\s-]?site\b/u.test(normalized) &&
    !/\b(?:not|no|without)\s+(?:an?\s+)?on[\s-]?site\b/u.test(normalized)
  ) {
    return ["onsite"];
  }
  return [];
}

/** Silence (no answer, no bytes) that ends a feed request. */
const SUMMARY_MAX_LENGTH = 280;

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function resolveProviderCompanyLabel(input: {
  targetLabel: string;
  targetStartingUrl: string;
  providerLabel: string;
  providerIdentifier: string | null;
}): string {
  // A source's URL or hostname identifies its host, not the employer. Check
  // before stripping provider/jobs words, which can leave a plausible-looking
  // fragment of an ATS domain in the company field.
  const targetUrl = tryParseUrl(input.targetStartingUrl);
  const normalizeAddress = (value: string) =>
    value.trim().replace(/\/+$/u, "").toLocaleLowerCase();
  const isSourceAddressLabel =
    targetUrl !== null &&
    [
      targetUrl.hostname,
      targetUrl.host,
      `${targetUrl.host}${targetUrl.pathname}`,
      input.targetStartingUrl,
    ].some(
      (address) =>
        normalizeAddress(address) === normalizeAddress(input.targetLabel),
    );
  const providerPattern = new RegExp(
    `\\b${escapeRegularExpression(input.providerLabel)}\\b`,
    "giu",
  );
  const cleanedTargetLabel = input.targetLabel
    .replace(providerPattern, " ")
    .replace(/\b(?:job board|jobs|careers)\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  const normalizedTargetLabel = normalizeText(cleanedTargetLabel);
  const isGenericTargetLabel = [
    "primary target",
    "target site",
    "job source",
    "careers source",
  ].includes(normalizedTargetLabel);
  if (cleanedTargetLabel && !isGenericTargetLabel && !isSourceAddressLabel) {
    return cleanedTargetLabel;
  }

  const providerCompany = (input.providerIdentifier ?? input.targetLabel)
    .replace(/[._-]+/gu, " ")
    .replace(/\bjobs?\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return providerCompany.replace(/\b\p{L}/gu, (character) =>
    character.toLocaleUpperCase(),
  );
}

function normalizeProviderJobUrl(
  value: string | null | undefined,
): string | null {
  const parsed = tryParseUrl(value ?? "");
  if (!parsed) {
    return null;
  }

  parsed.hash = "";
  parsed.search = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
  return parsed.toString();
}

export function isExactProviderJobTarget(
  job: {
    sourceJobId: string | null;
    canonicalUrl: string | null;
    applicationUrl: string | null;
  },
  targetUrl: string,
): boolean {
  const normalizedTarget = normalizeProviderJobUrl(targetUrl);
  if (!normalizedTarget) {
    return false;
  }

  if (
    [job.canonicalUrl, job.applicationUrl]
      .map(normalizeProviderJobUrl)
      .some((url) => url === normalizedTarget)
  ) {
    return true;
  }

  const sourceJobId = job.sourceJobId?.trim().toLowerCase();
  if (!sourceJobId) {
    return false;
  }

  const target = tryParseUrl(normalizedTarget);
  return Boolean(
    target?.pathname
      .split("/")
      .filter(Boolean)
      .some((segment) => {
        const normalizedSegment = segment.toLowerCase();
        return (
          normalizedSegment === sourceJobId ||
          normalizedSegment.endsWith(`_${sourceJobId}`) ||
          normalizedSegment.endsWith(`-${sourceJobId}`)
        );
      }),
  );
}

export function toProviderJobPosting(
  job: NormalizedPublicApiJobRecord,
  input: {
    target: JobDiscoveryTarget;
    artifact: Pick<SourceInstructionArtifact, "intelligence">;
    source: JobSource;
    provider: NonNullable<SourceIntelligenceArtifact["provider"]>;
  },
): JobPosting | null {
  const { provider } = input;
  if (!job.sourceJobId || !job.title || !job.canonicalUrl) {
    return null;
  }

  const description = htmlToText(job.description);
  const summaryText = description.replace(/\s+/g, " ").trim();
  const summary =
    summaryText.length > SUMMARY_MAX_LENGTH
      ? `${summaryText.slice(0, SUMMARY_MAX_LENGTH).replace(/\s+\S*$/, "")}…`
      : summaryText;
  const applicationUrl = job.applicationUrl ?? job.canonicalUrl;
  const canonicalUrl = isExactProviderJobTarget(job, input.target.startingUrl)
    ? input.target.startingUrl
    : job.canonicalUrl;
  const location = job.location?.trim() || "Unknown";
  const explicitCompany = job.company?.trim();
  const normalizedExplicitCompany = explicitCompany?.toLocaleLowerCase();
  const normalizedProviderLabel = provider.label.trim().toLocaleLowerCase();
  const company =
    explicitCompany &&
    normalizedExplicitCompany !== normalizedProviderLabel &&
    normalizedExplicitCompany !== provider.key.toLocaleLowerCase()
      ? explicitCompany
      : resolveProviderCompanyLabel({
          targetLabel: input.target.label,
          targetStartingUrl: input.target.startingUrl,
          providerLabel: provider.label,
          providerIdentifier: provider.providerIdentifier,
        });
  return JobPostingSchema.parse({
    source: input.source,
    sourceJobId: job.sourceJobId,
    discoveryMethod: "public_api",
    collectionMethod: "api",
    canonicalUrl,
    applicationUrl,
    title: job.title,
    company,
    location,
    workMode: inferWorkModes(`${location} ${job.workplaceType ?? ""}`),
    applyPath: "external_redirect",
    easyApplyEligible: false,
    postedAt: normalizeProviderDateTime(job.postedAtValue),
    postedAtText: null,
    providerUpdatedAt: normalizeProviderDateTime(job.providerUpdatedAtValue),
    discoveredAt: new Date().toISOString(),
    salaryText: null,
    summary: summary || null,
    description: description || job.title,
    keySkills: [],
    responsibilities: [],
    minimumQualifications: [],
    preferredQualifications: [],
    seniority: null,
    employmentType: job.employmentType,
    department: job.department,
    team: job.team,
    employerWebsiteUrl: null,
    // Provider listing URLs identify the source/ATS, not the employer.
    // This adapter has no independently employer-owned domain field.
    employerDomain: null,
    atsProvider: provider.label,
    providerKey: provider.key,
    providerBoardToken: provider.boardToken,
    providerIdentifier: provider.providerIdentifier,
    titleTriageOutcome: "pass",
    sourceIntelligence: input.artifact.intelligence,
    screeningHints: {},
    keywordSignals: [],
    benefits: [],
  });
}
