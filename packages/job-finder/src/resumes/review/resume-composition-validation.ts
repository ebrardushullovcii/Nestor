import { normalizeText, tokenize } from "../../shared/job-finder-text-and-ids";
import type {
  SavedJob,
  ResumeDraft,
  ResumeValidationIssue,
} from "@nestor/contracts";
import { isGeneratedClassResumeOrigin } from "../content/resume-generated-bullets";
import { buildPreviewSectionsFromResumeDraft } from "../documents/resume-render-document";
import { buildPriorityJobTerms } from "../editing/resume-workspace-primitives";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createWholePhraseMatcher(candidate: string) {
  const normalized = normalizeText(candidate);
  const candidateTokens = new Set(tokenize(candidate));
  return (phrase: string): boolean => {
    const desiredTokens = tokenize(phrase);

    if (desiredTokens.length === 0) {
      return false;
    }

    if (desiredTokens.length === 1) {
      return candidateTokens.has(desiredTokens[0] ?? "");
    }

    return new RegExp(
      `(^|\\s)${escapeRegex(normalizeText(phrase))}($|\\s)`,
    ).test(normalized);
  };
}

const candidateResumeEvidenceSourceKinds = new Set([
  "resume",
  "profile",
  "proof",
  "user",
]);

function hasCandidateResumeEvidenceRef(
  refs: ReadonlyArray<{ sourceKind: string }>,
): boolean {
  return refs.some((ref) =>
    candidateResumeEvidenceSourceKinds.has(ref.sourceKind),
  );
}

function hasVisibleGeneratedResumeContent(
  section: ResumeDraft["sections"][number],
): boolean {
  return (
    section.included &&
    isGeneratedClassResumeOrigin(section.origin) &&
    (Boolean(section.text?.trim()) ||
      section.bullets.some((bullet) => bullet.included) ||
      section.entries.some(
        (entry) =>
          entry.included &&
          (Boolean(entry.title) ||
            Boolean(entry.summary) ||
            entry.bullets.some((bullet) => bullet.included)),
      ))
  );
}

/**
 * Legacy tailored assets only contain flat preview lines. Those lines cannot
 * be treated as candidate evidence unless they retain a profile record or an
 * explicit candidate-source reference. Report missing sources as information.
 */
function hasUntraceableGeneratedResumeContent(draft: ResumeDraft): boolean {
  const generatedSections = draft.sections.filter(
    hasVisibleGeneratedResumeContent,
  );

  if (generatedSections.length === 0) {
    return false;
  }

  return generatedSections.some(
    (section) =>
      !(
        Boolean(section.profileRecordId) ||
        hasCandidateResumeEvidenceRef(section.sourceRefs) ||
        section.entries.some(
          (entry) =>
            Boolean(entry.profileRecordId) ||
            hasCandidateResumeEvidenceRef(entry.sourceRefs) ||
            entry.bullets.some((bullet) =>
              hasCandidateResumeEvidenceRef(bullet.sourceRefs),
            ),
        ) ||
        section.bullets.some((bullet) =>
          hasCandidateResumeEvidenceRef(bullet.sourceRefs),
        )
      ),
  );
}

function hasGeneratedProfileRecordBoundary(draft: ResumeDraft): boolean {
  return draft.sections.some(
    (section) =>
      section.included &&
      isGeneratedClassResumeOrigin(section.origin) &&
      section.entries.some(
        (entry) => entry.included && Boolean(entry.profileRecordId),
      ),
  );
}

export function appendKeywordIssues(
  input: { draft: ResumeDraft; job: SavedJob; pageCount?: number | null },
  issues: ResumeValidationIssue[],
) {
  const visibleText = normalizeText(
    buildPreviewSectionsFromResumeDraft(input.draft)
      .flatMap((section) => section.lines)
      .join(" "),
  );
  const keywordTargets = buildPriorityJobTerms(input.job);
  const matchesVisiblePhrase = createWholePhraseMatcher(visibleText);
  const matchingKeywords = keywordTargets.filter((skill) =>
    matchesVisiblePhrase(skill),
  );

  if (keywordTargets.length > 0 && matchingKeywords.length === 0) {
    issues.push({
      id: `issue_keywords_${input.draft.id}`,
      severity: "info",
      category: "poor_keyword_coverage",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: "The current draft does not yet echo the saved job keywords.",
    });
  }
}

export function appendCompositionIssues(
  input: { draft: ResumeDraft; job: SavedJob; pageCount?: number | null },
  issues: ResumeValidationIssue[],
  {
    includedLineCount,
    hasExperienceContent,
    includedSections,
  }: {
    includedLineCount: number;
    hasExperienceContent: boolean;
    includedSections: ResumeDraft["sections"];
  },
) {
  if (
    includedLineCount < 5 ||
    !hasExperienceContent ||
    includedSections.length < 2
  ) {
    issues.push({
      id: `issue_thin_${input.draft.id}`,
      severity: "warning",
      category: "thin_output",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: "This draft has little visible work history.",
    });
  }

  const isThinOutput =
    includedLineCount < 5 ||
    !hasExperienceContent ||
    includedSections.length < 2;
  const hasGeneratedResumeContent = input.draft.sections.some(
    hasVisibleGeneratedResumeContent,
  );

  // Checks the person cannot act on are quiet notes, never blockers.
  if (hasUntraceableGeneratedResumeContent(input.draft)) {
    issues.push({
      id: `issue_traceability_${input.draft.id}`,
      severity: "info",
      category: "low_confidence_fact",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: "Some wording from the preview has no saved source.",
    });
  }

  if (
    isThinOutput &&
    hasGeneratedResumeContent &&
    !hasGeneratedProfileRecordBoundary(input.draft)
  ) {
    issues.push({
      id: `issue_thin_fallback_${input.draft.id}`,
      severity: "info",
      category: "low_confidence_fact",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: "This short draft has no linked work or project records.",
    });
  }

  // Length is advice, never a block: the person decides whether a longer
  // resume is right for the job.
  if (input.pageCount && input.pageCount > input.draft.targetPageCount) {
    issues.push({
      id: `issue_page_overflow_${input.draft.id}`,
      severity: "info",
      category: "page_overflow",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: `The resume runs to ${input.pageCount} pages; the target is ${input.draft.targetPageCount}. Hide lines you do not need, or keep it as it is.`,
    });
  }

  if (input.draft.status === "stale" || input.draft.staleReason) {
    issues.push({
      id: `issue_stale_${input.draft.id}`,
      severity: "warning",
      category: "stale_approval",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message:
        input.draft.staleReason ??
        "This approved resume is stale and should be re-reviewed.",
    });
  }
}
