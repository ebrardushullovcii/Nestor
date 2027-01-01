import {
  stripGuidanceLabelPrefix,
  deduplicateTopicLines,
} from "../instructions/source-guidance-topics";
import type { BuildSourceIntelligenceInput } from "../instructions/source-intelligence-input";
import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import { lineReportsAuthRequirement } from "./source-apply-path";

const CONSENT_MARKER_PATTERN =
  /\bconsent\b|\bcookie(?:yes|bot|s)?\b[^.;!?\n]{0,30}\b(?:banner|modal|popup|dialog|overlay|notice|wall)\b/iu;

const QUESTION_SURFACE_HINT_PATTERN =
  /\b(?:question|questions|screening|questionnaire|form fields?|work authorization|salary expectation|cover letter|motivation|custom prompts?|application steps?|wizard steps?)\b/iu;

const NON_APPLY_GUIDANCE_LABEL_PATTERN =
  /^(?:navigation note|filter note|reliable control|detail note):/iu;

const APPLICATION_SURFACE_CONTEXT_PATTERN =
  /\b(?:apply|application|applicant|candidate|screening|questionnaire|wizard|submit(?:ting|ted|sion)?|cover letter|motivation|intake form)\b/iu;

const NON_APPLY_SURFACE_CONTEXT_PATTERN =
  /\b(?:search (?:box|bar|form|filter|filters|input|results?)|filter (?:form|fields?|panel|sidebar|controls?)|listing (?:cards?|grid|page|results?|list)|pagination|load more|infinite scroll|navigation (?:menu|bar|links?)|nav bar|footer|faq\b|job description|detail page|results page|board index)\b/iu;

function isApplicationQuestionSurfaceHint(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed || NON_APPLY_GUIDANCE_LABEL_PATTERN.test(trimmed)) {
    return false;
  }
  const explicitApplyNote = /^apply note:/iu.test(trimmed);
  const body = stripGuidanceLabelPrefix(trimmed);
  if (!body || !QUESTION_SURFACE_HINT_PATTERN.test(body)) {
    return false;
  }
  const hasApplyContext = APPLICATION_SURFACE_CONTEXT_PATTERN.test(body);
  if (NON_APPLY_SURFACE_CONTEXT_PATTERN.test(body) && !hasApplyContext) {
    return false;
  }
  return explicitApplyNote || hasApplyContext;
}

const RESUME_UPLOAD_HINT_PATTERN =
  /\b(?:resume|cv)\b[^.;!?\n]{0,40}\b(?:upload|attach|file|pdf|docx|dropzone|input|field|import)\b|\b(?:upload|attach)\b[^.;!?\n]{0,40}\b(?:resume|cv)\b/iu;

export function collectApplyEvidence(
  input: BuildSourceIntelligenceInput,
  orderedAttempts: readonly SourceDebugWorkerAttempt[],
) {
  const authMarkers = deduplicateTopicLines(
    orderedAttempts.flatMap((attempt) => {
      const markers: string[] = [];
      if (attempt.outcome === "blocked_auth" && attempt.resultSummary.trim()) {
        markers.push(attempt.resultSummary.trim());
      }
      const isApplyOrReplay =
        attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification";
      if (
        isApplyOrReplay &&
        lineReportsAuthRequirement(attempt.resultSummary, true)
      ) {
        markers.push(attempt.resultSummary.trim());
      }
      for (const fact of attempt.confirmedFacts) {
        const isApplyFact = /^apply note:/i.test(fact);
        if (lineReportsAuthRequirement(fact, isApplyFact || isApplyOrReplay)) {
          markers.push(stripGuidanceLabelPrefix(fact));
        }
      }
      for (const warning of [
        ...(attempt.phaseEvidence?.warnings ?? []),
        ...(attempt.blockerSummary ? [attempt.blockerSummary] : []),
      ]) {
        if (lineReportsAuthRequirement(warning, false)) {
          markers.push(stripGuidanceLabelPrefix(warning));
        }
      }
      return markers;
    }),
  );
  const consentMarkers = deduplicateTopicLines(
    orderedAttempts.flatMap((attempt) => [
      ...(attempt.phaseEvidence?.warnings ?? []).filter((warning) =>
        CONSENT_MARKER_PATTERN.test(warning),
      ),
      ...(attempt.blockerSummary &&
      CONSENT_MARKER_PATTERN.test(attempt.blockerSummary)
        ? [attempt.blockerSummary]
        : []),
      ...attempt.confirmedFacts
        .filter((fact) => CONSENT_MARKER_PATTERN.test(fact))
        .map(stripGuidanceLabelPrefix),
    ]),
  );
  const questionSurfaceHints = deduplicateTopicLines([
    ...(
      input.currentArtifact?.intelligence.apply.questionSurfaceHints ?? []
    ).filter((hint) => isApplicationQuestionSurfaceHint(hint)),
    ...orderedAttempts.flatMap((attempt) => {
      const isApplyOrReplay =
        attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification";
      return [
        ...attempt.confirmedFacts
          .filter(
            (fact) =>
              (/^apply note:/iu.test(fact) || isApplyOrReplay) &&
              isApplicationQuestionSurfaceHint(fact),
          )
          .map(stripGuidanceLabelPrefix),
        ...(isApplyOrReplay &&
        isApplicationQuestionSurfaceHint(attempt.resultSummary)
          ? [attempt.resultSummary.trim()]
          : []),
      ];
    }),
  ]);
  const resumeUploadHints = deduplicateTopicLines([
    ...(input.currentArtifact?.intelligence.apply.resumeUploadHints ?? []),
    ...orderedAttempts.flatMap((attempt) => [
      ...attempt.confirmedFacts
        .filter((fact) => RESUME_UPLOAD_HINT_PATTERN.test(fact))
        .map(stripGuidanceLabelPrefix),
      ...((attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification") &&
      RESUME_UPLOAD_HINT_PATTERN.test(attempt.resultSummary)
        ? [attempt.resultSummary.trim()]
        : []),
    ]),
  ]);
  return {
    authMarkers,
    consentMarkers,
    questionSurfaceHints,
    resumeUploadHints,
  };
}
