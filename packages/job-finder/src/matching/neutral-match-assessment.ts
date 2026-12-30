import { buildBookkeepingDimensions } from "./matching-dimensions";
import {
  type CandidateProfile,
  type JobRequirementAssessment,
  type JobSearchPreferences,
  type MatchAssessment,
  type MatchAssessmentPostingInput,
} from "@nestor/contracts";
import { evaluateCompensationFit } from "./matching-compensation";
import { MATCH_ASSESSMENT_SCORER_VERSION } from "./match-assessment-session";

// Boards publish more than one value in a single field: "Full-Time/Part-Time",
// "Contract or Permanent", "Mid, Senior". Read as one string, the part-time
// job a person asked for looked like a conflict with their part-time
// preference. Each stated value is compared on its own, and one match is
// enough.

/**
 * The assessment of a job the model has not judged yet (ADR 0041). It holds
 * only what needs no judgment: salary arithmetic against the saved minimum,
 * the application path's effort, and the requirements the model listed when
 * it read the listing in full. Role, place, level and the score are the
 * model's to decide; until it has, the job says it is not judged yet, and no
 * title, place or keyword rule guesses in its place.
 */
export function createMatchAssessment<
  TPosting extends MatchAssessmentPostingInput,
>(
  _profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  posting: TPosting,
  extractedRequirements: readonly JobRequirementAssessment[] = [],
): MatchAssessment {
  return {
    scorerVersion: MATCH_ASSESSMENT_SCORER_VERSION,
    contextFingerprint: null,
    postingFingerprint: null,
    score: 0,
    scoreIsUpperBound: false,
    compensationFit: evaluateCompensationFit(
      posting.salaryText,
      searchPreferences.compensation,
    ),
    locationReach: "unknown",
    titleFamilyMatch: null,
    dimensions: {
      roleSuitability: {
        state: "unknown",
        explanation: NOT_JUDGED_EXPLANATION,
        evidence: [],
      },
      preferenceAlignment: {
        state: "unknown",
        explanation: NOT_JUDGED_EXPLANATION,
        evidence: [],
      },
      ...buildBookkeepingDimensions({
        posting,
        searchPreferences,
        requirements: extractedRequirements,
      }),
    },
    reasons: [],
    gaps: [],
    recommendation: "review_before_applying",
    recommendationRationale: NOT_JUDGED_EXPLANATION,
    requirements: [...extractedRequirements],
    judgment: null,
  };
}

const NOT_JUDGED_EXPLANATION =
  "Not judged yet. The AI judges this job against your profile and goals after a search, or when you choose Judge fit.";
