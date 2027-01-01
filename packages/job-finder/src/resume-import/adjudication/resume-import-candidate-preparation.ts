import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportFieldCandidate,
  ResumeImportRun,
  CandidateProfile,
} from "@nestor/contracts";
import {
  isObject,
  stripImportFormatting,
} from "../workflow/resume-import-common";
import {
  normalizeText,
  uniqueStrings,
} from "../../shared/job-finder-text-and-ids";
import { enrichExperienceCandidatesFromNearbyMarkers } from "../field-evidence/resume-import-experience-markers";
import { hasExplicitUserDecision } from "../workflow/resume-import-concurrent-edits";

/**
 * With a model, the model reads every section and nothing else reads the
 * resume (ADR 0041). Without one (tests, or a build with no AI at all) the
 * rule reader stands in: regex literals beside the built-in stage reader.
 */
export function readsWithoutModel(ctx: Pick<ProfileContext, "aiClient">) {
  return ctx.aiClient.getStatus("writing").kind === "deterministic";
}

/**
 * The model returned a fact for this field: a value, not an empty slot.
 * Whether that fact is right is the model's call, not ours.
 */
export function modelReturnedValue(
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (candidate.resolutionReason === "empty_record_candidate") return false;
  const { value } = candidate;
  if (value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value))
    return Object.values(value).some(
      (entry) =>
        entry !== null &&
        entry !== false &&
        !(typeof entry === "string" && !entry.trim()) &&
        !(Array.isArray(entry) && entry.length === 0),
    );
  return true;
}

/**
 * Offline rule reader only (no model configured): its regex readings count
 * when a name, contact, role or school it found is in the text itself or was
 * seen on the page. With a model this is the model's call instead.
 */
export function ruleReaderFoundResumeDetails(
  candidates: readonly ResumeImportFieldCandidate[],
  bundle: { fullText?: string | null },
): boolean {
  const sourceText = normalizeText(
    stripImportFormatting(bundle.fullText ?? ""),
  );
  const inText = (value: unknown) =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    sourceText.includes(normalizeText(stripImportFormatting(value)));
  return candidates.some((candidate) => {
    if (
      ["invalid_source_structure", "empty_record_candidate"].includes(
        candidate.resolutionReason ?? "",
      )
    )
      return false;
    const seen = (candidate.visualEvidence?.length ?? 0) > 0;
    const { section, key } = candidate.target;
    if (
      (section === "identity" && key === "fullName") ||
      (section === "contact" && ["email", "phone"].includes(key))
    )
      return inText(candidate.value) || seen;
    if (
      ["experience", "education"].includes(section) &&
      isObject(candidate.value)
    )
      return (
        seen ||
        [
          candidate.value.companyName,
          candidate.value.schoolName,
          candidate.value.title,
          candidate.value.degree,
        ].some(inText)
      );
    return false;
  });
}

/** The rule reader's fill-ins for experience records, only without a model. */
export function withRuleReaderMarkers(
  ctx: Pick<ProfileContext, "aiClient">,
  bundle: Parameters<typeof enrichExperienceCandidatesFromNearbyMarkers>[0],
  candidates: ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  return readsWithoutModel(ctx)
    ? enrichExperienceCandidatesFromNearbyMarkers(bundle, candidates)
    : candidates;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeInlineText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

export function promoteEducationScalarCandidates(
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const promoted: ResumeImportFieldCandidate[] = [];
  const scalarEducationCandidates = candidates.filter(
    (candidate) =>
      candidate.target.section === "education" &&
      candidate.target.key !== "record" &&
      !isObjectRecord(candidate.value),
  );

  for (const candidate of candidates) {
    if (
      candidate.target.section !== "education" ||
      candidate.target.key !== "record" ||
      typeof candidate.value !== "string"
    ) {
      promoted.push(candidate);
      continue;
    }

    const text = normalizeInlineText(candidate.value);
    const relatedScalars = scalarEducationCandidates.filter(
      (entry) =>
        normalizeInlineText(entry.value) &&
        text.includes(normalizeInlineText(entry.value)),
    );
    const schoolScalar = relatedScalars.find(
      (entry) =>
        /institution|school|university|college/i.test(entry.label) ||
        entry.target.key === "institution",
    );
    const degreeScalar = relatedScalars.find((entry) =>
      /degree|bachelor|master|phd/i.test(entry.label),
    );
    const startScalar = relatedScalars.find((entry) =>
      /start/i.test(entry.label),
    );
    const endScalar = relatedScalars.find((entry) =>
      /graduation|end/i.test(entry.label),
    );
    const dateRange = text.match(
      /((?:[A-Za-z]{3,9}\s+)?\d{4})\s*[–—-]\s*((?:[A-Za-z]{3,9}\s+)?\d{4}|present|current)/i,
    );
    const schoolName = normalizeInlineText(schoolScalar?.value) || null;
    const { degree, fieldOfStudy } = parseEducationDegree(degreeScalar);

    if (!schoolName || !degree) {
      promoted.push(candidate);
      continue;
    }

    promoted.push({
      ...candidate,
      value: {
        schoolName,
        degree,
        fieldOfStudy,
        location: null,
        startDate:
          normalizeInlineText(startScalar?.value) || dateRange?.[1] || null,
        endDate:
          normalizeInlineText(endScalar?.value) || dateRange?.[2] || null,
        summary: null,
      },
      normalizedValue: null,
      valuePreview: null,
      notes: uniqueStrings([
        ...candidate.notes,
        "education_scalar_record_promoted",
      ]),
    });
  }

  return promoted;
}

/** A refresh offers a new read for review; it never replaces confirmed facts. */
export function refreshSuggestions(
  trigger: ResumeImportRun["trigger"],
  candidates: ResumeImportFieldCandidate[],
  originalProfile: CandidateProfile,
): ResumeImportFieldCandidate[] {
  const alreadyRead =
    originalProfile.baseResume.lastAnalyzedAt !== null ||
    originalProfile.baseResume.extractionStatus === "ready";
  return trigger !== "refresh" || !alreadyRead
    ? candidates
    : candidates.map((candidate) =>
        candidate.resolution === "auto_applied" &&
        !hasExplicitUserDecision(candidate)
          ? {
              ...candidate,
              resolution: "needs_review",
              resolutionReason: "resume_refresh_review",
              resolvedAt: null,
            }
          : candidate,
      );
}

function mergeCurrentResolution(
  candidate: ResumeImportFieldCandidate,
  currentCandidate: ResumeImportFieldCandidate | undefined,
): ResumeImportFieldCandidate {
  if (!currentCandidate || !hasExplicitUserDecision(currentCandidate)) {
    return candidate;
  }

  return {
    ...candidate,
    resolution: currentCandidate.resolution,
    resolutionReason: currentCandidate.resolutionReason,
    resolvedAt: currentCandidate.resolvedAt,
    value: currentCandidate.value,
    normalizedValue: currentCandidate.normalizedValue,
    valuePreview: currentCandidate.valuePreview,
    evidenceText: currentCandidate.evidenceText,
    confidence: currentCandidate.confidence,
    notes: currentCandidate.notes,
    alternatives: currentCandidate.alternatives,
    conflictChoices: currentCandidate.conflictChoices,
    visualEvidence: currentCandidate.visualEvidence,
  };
}

export function preserveCurrentCandidateDecisions(
  nextCandidates: readonly ResumeImportFieldCandidate[],
  currentCandidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const currentById = new Map(
    currentCandidates.map((candidate) => [candidate.id, candidate]),
  );

  return nextCandidates.map((candidate) =>
    mergeCurrentResolution(candidate, currentById.get(candidate.id)),
  );
}

export async function preserveLatestCandidateDecisions(
  ctx: ProfileContext,
  runId: string,
  candidates: readonly ResumeImportFieldCandidate[],
): Promise<ResumeImportFieldCandidate[]> {
  return preserveCurrentCandidateDecisions(
    candidates,
    await ctx.repository.listResumeImportFieldCandidates({ runId }),
  );
}

function parseEducationDegree(
  degreeScalar: ResumeImportFieldCandidate | undefined,
) {
  let degree = normalizeInlineText(degreeScalar?.value) || null;
  let fieldOfStudy: string | null = null;

  if (degree) {
    const degreeWithField = degree.match(
      /^(.*?(?:degree|bachelor|master|phd)(?:\s*\([^)]*\))?)(?:\s+in\s+|,\s+)(.+)$/i,
    );
    if (degreeWithField) {
      degree = normalizeInlineText(degreeWithField[1]);
      fieldOfStudy = normalizeInlineText(degreeWithField[2]) || null;
    }
  }

  return { degree, fieldOfStudy };
}
