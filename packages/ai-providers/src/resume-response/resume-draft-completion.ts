import { buildResumeSkillContextFilter } from "../resume-grounding/resume-skill-context";
import {
  ResumeRevisionSchema,
  TailoredResumeDraftSchema,
  type TailoredResumeGenerationProvenance,
} from "../shared";
import { buildDeterministicStructuredResumeDraft } from "../deterministic/resume-tailoring/tailored-resume-draft";
import { composeDeterministicFullText } from "../deterministic/resume-tailoring/resume-text-rendering";
import { uniqueStrings } from "../deterministic/utils";
import { buildSavedProjectResumeEntry } from "../deterministic/resume-tailoring/tailored-resume-draft";
import { parseEvidenceLinkedText } from "../resume-grounding/resume-evidence-text";
import {
  parseSkillProposalList,
  alignSkillSources,
  sanitizeStringArray,
  sanitizeStructuredEntries,
} from "./resume-proposal-fields";
import {
  selectGroundedResumeText,
  selectGroundedResumeBullets,
  selectCanonicalStringList,
  type ResumeGenerationQualityAccumulator,
  type ResumeRewriteContext,
} from "./resume-grounded-prose";
import {
  type CanonicalExperienceEvidence,
  collectWriterHiddenRecordIds,
  normalizeExperienceEntries,
} from "./resume-experience-entries";
import { normalizeProjectEntries } from "./resume-project-entries";

export function summarizeError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  return "Unknown error";
}

export function logFallbackError(operation: string, error: unknown): void {
  try {
    console.error(
      `[AI Provider] ${operation} failed. ${summarizeError(error)}`,
    );
  } catch {
    // Logging must never interrupt the caller. This can happen when a
    // detached desktop process outlives its original stdio pipe.
  }
}

export function completeTailoredResumeDraft(
  primary: unknown,
  fallbackInput: Parameters<typeof buildDeterministicStructuredResumeDraft>[0],
) {
  const fallback = buildDeterministicStructuredResumeDraft(fallbackInput);
  const normalizedPrimary =
    primary && typeof primary === "object" && !Array.isArray(primary)
      ? (primary as Record<string, unknown>)
      : {};
  if (
    "currentResume" in fallbackInput &&
    fallbackInput.currentResume &&
    "edits" in normalizedPrimary
  ) {
    return TailoredResumeDraftSchema.parse({
      ...fallback,
      revision: ResumeRevisionSchema.parse(normalizedPrimary),
    });
  }
  const parsedHeadline = parseEvidenceLinkedText(
    normalizedPrimary.headline,
    normalizedPrimary.headlineEvidenceRefs,
  );
  const parsedCoreSkills = parseSkillProposalList(normalizedPrimary.coreSkills);
  const sanitizedCoreSkills = parsedCoreSkills.skills;
  const sanitizedExperienceEntries = sanitizeStructuredEntries<{
    title?: string | null;
    employer?: string | null;
    location?: string | null;
    dateRange?: string | null;
    summary?: unknown;
    summaryEvidenceRefs?: unknown;
    bullets?: unknown[];
    bulletEvidenceRefs?: unknown;
    profileRecordId?: string | null;
  }>(normalizedPrimary.experienceEntries, "bullets");
  const sanitizedProjectEntries = sanitizeStructuredEntries<{
    name?: string | null;
    role?: string | null;
    summary?: unknown;
    summaryEvidenceRefs?: unknown;
    outcome?: unknown;
    outcomeEvidenceRefs?: unknown;
    bullets?: unknown[];
    bulletEvidenceRefs?: unknown;
    profileRecordId?: string | null;
  }>(normalizedPrimary.projectEntries, "bullets");
  const sanitizedTargetedKeywords = sanitizeStringArray(
    normalizedPrimary.targetedKeywords,
  );
  const parsedAdditionalSkills = parseSkillProposalList(
    normalizedPrimary.additionalSkills,
  );
  const sanitizedAdditionalSkills = parsedAdditionalSkills.skills;
  const quality: ResumeGenerationQualityAccumulator = {
    proposedRewriteCount: 0,
    acceptedRewriteCount: 0,
    unverifiedRewriteCount: 0,
    rejectedRewriteCount: 0,
    acceptedRewriteCharacters: 0,
    acceptedInferredRewriteCount: 0,
  };
  const isCompetency = buildResumeSkillContextFilter(
    fallbackInput.job,
    fallbackInput.profile,
  );
  const rewriteContext: ResumeRewriteContext = { quality };
  const label = fallback.label;
  const summary =
    selectGroundedResumeText({
      generated: normalizedPrimary.summary,
      companionEvidenceRefs: normalizedPrimary.summaryEvidenceRefs,
      fallback: fallback.summary,
      canonical: fallbackInput.profile.summary,
      rewriteContext,
    }) ?? fallback.summary;
  const { bullets: experienceHighlights } = selectGroundedResumeBullets(
    normalizedPrimary.experienceHighlights,
    normalizedPrimary.experienceHighlightEvidenceRefs,
    fallback.experienceHighlights,
    fallback.experienceHighlights,
    rewriteContext,
  );
  const coreSkills =
    sanitizedCoreSkills.length > 0 ? sanitizedCoreSkills : fallback.coreSkills;
  // The model's skill lists stand (ADR 0041); a saved strategy can still
  // limit them to the skills it chose. Whether the person's evidence backs a
  // skill the profile does not show is the fact check's call: in aggressive
  // tailoring such a skill becomes a line to confirm.
  const strategyCoreSkills = coreSkills;
  const finalCoreSkills =
    uniqueStrings(strategyCoreSkills).filter(isCompetency);
  const finalCoreSkillSources = alignSkillSources(
    finalCoreSkills,
    parsedCoreSkills.sources,
  );
  const additionalCandidates =
    sanitizedAdditionalSkills.length > 0
      ? sanitizedAdditionalSkills
      : fallback.additionalSkills;
  const targetedKeywords = selectCanonicalStringList(
    sanitizedTargetedKeywords,
    fallback.targetedKeywords,
  );
  const groundedAdditionalSkills = uniqueStrings(additionalCandidates)
    .filter(
      (skill) =>
        !finalCoreSkills.some(
          (coreSkill) => coreSkill.toLowerCase() === skill.toLowerCase(),
        ),
    )
    // The writer's whole list stands: the person's other skills are no
    // longer appended after it, so a cut here would drop them silently.
    .filter(isCompetency);
  const groundedAdditionalSkillSources = alignSkillSources(
    groundedAdditionalSkills,
    parsedAdditionalSkills.sources,
  );
  const notes = [...fallback.notes];
  const canonicalExperienceEvidenceByRecordId = new Map(
    fallbackInput.profile.experiences.map((experience) => [
      experience.id,
      {
        summary: experience.summary,
        bullets: experience.achievements,
      } satisfies CanonicalExperienceEvidence,
    ]),
  );
  const experienceEntries =
    sanitizedExperienceEntries.length > 0
      ? normalizeExperienceEntries(
          sanitizedExperienceEntries,
          fallback.experienceEntries,
          canonicalExperienceEvidenceByRecordId,
          rewriteContext,
        )
      : fallback.experienceEntries;
  const hiddenProjectIds = collectWriterHiddenRecordIds(
    normalizedPrimary.projectEntries,
  );
  // Apply the writer's edits to the saved record so it can use any project it
  // saw in its evidence. Projects it leaves unchanged keep their saved text.
  const visibleProjects = fallbackInput.profile.projects
    .filter((project) => !hiddenProjectIds.has(project.id))
    .map(buildSavedProjectResumeEntry);
  const projectEntries = normalizeProjectEntries(
    sanitizedProjectEntries,
    visibleProjects,
    rewriteContext,
  );
  // A role the writer left off stays on the draft, hidden, for the person to
  // show again; it is never removed from the record.
  const hiddenRoleIds = collectWriterHiddenRecordIds(
    normalizedPrimary.experienceEntries,
  );
  const coverageMetadata = fallback.coverageMetadata.map((decision) =>
    hiddenRoleIds.has(decision.profileRecordId) &&
    (decision.classification === "detailed" ||
      decision.classification === "compact")
      ? {
          ...decision,
          classification: "suggested_hidden" as const,
          reasons: [
            ...decision.reasons,
            "The writer left this role off for this job.",
          ],
        }
      : decision,
  );
  const generationProvenance = describeModelDraftProvenance(quality, notes);
  const languages = fallback.languages;
  const fullText = composeDeterministicFullText({
    label,
    summary,
    experienceHighlights,
    coreSkills: finalCoreSkills,
    experienceEntries,
    projectEntries,
    educationEntries: fallback.educationEntries,
    certificationEntries: fallback.certificationEntries,
    additionalSkills: groundedAdditionalSkills,
    languages,
    targetedKeywords,
    notes,
  });

  return TailoredResumeDraftSchema.parse({
    ...fallback,
    ...(parsedHeadline?.text ? { headline: parsedHeadline.text } : {}),
    ...(parsedHeadline ? { headlineSource: parsedHeadline } : {}),
    languagePresentation: normalizedPrimary.languagePresentation,
    summarySource:
      parseEvidenceLinkedText(
        normalizedPrimary.summary,
        normalizedPrimary.summaryEvidenceRefs,
      ) ?? undefined,
    hiddenProjectIds: [...hiddenProjectIds],
    label,
    summary,
    experienceHighlights,
    coreSkills: finalCoreSkills,
    ...(finalCoreSkillSources.length > 0
      ? { coreSkillSources: finalCoreSkillSources }
      : {}),
    targetedKeywords,
    coverageMetadata,
    experienceEntries,
    projectEntries,
    educationEntries: fallback.educationEntries,
    certificationEntries: fallback.certificationEntries,
    additionalSkills: groundedAdditionalSkills,
    ...(groundedAdditionalSkillSources.length > 0
      ? { additionalSkillSources: groundedAdditionalSkillSources }
      : {}),
    languages,
    fullText,
    compatibilityScore:
      typeof normalizedPrimary.compatibilityScore === "number"
        ? normalizedPrimary.compatibilityScore
        : fallback.compatibilityScore,
    generationQuality: {
      strategy:
        quality.acceptedRewriteCount > 0 ? "evidence_linked" : "deterministic",
      ...quality,
    },
    generationProvenance,
    notes,
  });
}

const DETERMINISTIC_TAILORER_NOTE =
  "Used the built-in deterministic resume tailorer.";

function describeModelDraftProvenance(
  quality: ResumeGenerationQualityAccumulator,
  notes: string[],
): TailoredResumeGenerationProvenance {
  const accepted = quality.acceptedRewriteCount;
  if (accepted > 0) {
    const deterministicNoteIndex = notes.indexOf(DETERMINISTIC_TAILORER_NOTE);
    if (deterministicNoteIndex >= 0) {
      notes.splice(deterministicNoteIndex, 1);
    }
    const detail = `Created with AI: ${accepted} ${accepted === 1 ? "line" : "lines"} in the model's own wording.`;
    notes.unshift(detail);
    return { method: "ai", reason: null, detail };
  }
  const deterministicNoteIndex = notes.indexOf(DETERMINISTIC_TAILORER_NOTE);
  if (deterministicNoteIndex >= 0) {
    notes.splice(deterministicNoteIndex, 1);
  }
  const detail =
    "AI completed the review without proposing wording changes, so your wording stayed unchanged.";
  notes.unshift(detail);
  return { method: "ai", reason: null, detail };
}
