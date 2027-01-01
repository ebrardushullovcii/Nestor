import type {
  CandidateProfile,
  JobPosting,
  JobSearchPreferences,
  ResumeCareerFamilyFit,
  ResumeCoverageClassification,
  ResumeCoverageDecision,
} from "@nestor/contracts";
import {
  detectTargetFamilies,
  classifyCareerFamilyFit,
  buildTargetTokens,
  buildTargetFamilyTokens,
} from "./resume-coverage-target";
import {
  type WorkHistoryRange,
  getRange,
  hasUsableWorkHistory,
  coversMeaningfulGap,
} from "./resume-coverage-timeline";

export interface ScoredExperience {
  experience: CandidateProfile["experiences"][number];
  originalIndex: number;
  range: WorkHistoryRange;
  careerFamilyFit: ResumeCareerFamilyFit;
  hasGroundedTechnicalEvidence: boolean;
}

function buildGuidance(input: {
  classification: ResumeCoverageClassification;
  careerFamilyFit: ResumeCareerFamilyFit;
  coversMeaningfulGap: boolean;
  isOlderStrongFit: boolean;
  tailoringMode: JobSearchPreferences["tailoringMode"];
}): string[] {
  const guidance: string[] = [];

  if (input.classification === "suggested_hidden") {
    if (input.coversMeaningfulGap) {
      guidance.push(
        "Hidden by default for review: this role can close a meaningful work-history gap, but it should stay compact if shown.",
      );
    } else {
      guidance.push(
        "Hidden by default for review: this role has a weaker career-family fit for the target job.",
      );
    }
  }

  if (input.classification === "compact") {
    if (input.coversMeaningfulGap) {
      guidance.push(
        "Compact gap-coverage role: keep it brief unless the employer needs full continuity.",
      );
    } else if (input.careerFamilyFit === "weak") {
      guidance.push(
        input.tailoringMode === "aggressive"
          ? "Compact strong-rewrite role: phrasing is grounded in stored facts, so review before expanding it."
          : "Compact weak-fit role: keep only the most grounded transferable detail.",
      );
    } else if (input.careerFamilyFit === "unrelated") {
      guidance.push(
        "Compact continuity role: preserve the grounded title, employer, dates, and only verified detail.",
      );
    } else if (input.isOlderStrongFit) {
      guidance.push(
        "Compact older strong-fit role: included for career coverage without crowding recent experience.",
      );
    }
  }

  return guidance;
}

export function deriveResumeCoveragePlan(input: {
  profile: Pick<CandidateProfile, "experiences" | "targetRoles">;
  searchPreferences: Pick<
    JobSearchPreferences,
    "targetRoles" | "jobFamilies" | "tailoringMode"
  >;
  job: Pick<
    JobPosting,
    | "title"
    | "keySkills"
    | "summary"
    | "responsibilities"
    | "minimumQualifications"
    | "preferredQualifications"
  >;
}): ResumeCoverageDecision[] {
  const targetTokens = new Set(buildTargetTokens(input));
  const targetFamilies = detectTargetFamilies(
    new Set(buildTargetFamilyTokens(input)),
  );
  const scored = input.profile.experiences
    .map((experience, originalIndex): ScoredExperience => {
      const fit = classifyCareerFamilyFit({
        experience,
        job: input.job,
        targetTokens,
        targetFamilies,
      });

      return {
        experience,
        originalIndex,
        range: getRange(experience),
        ...fit,
      };
    })
    .sort((left, right) => {
      const dateSort = right.range.sortMonth - left.range.sortMonth;
      return dateSort === 0
        ? left.originalIndex - right.originalIndex
        : dateSort;
    });
  const strongFit = scored.filter(
    (entry) => entry.careerFamilyFit === "strong",
  );
  const defaultIncluded = scored.filter(
    (entry) =>
      entry.careerFamilyFit === "strong" ||
      hasUsableWorkHistory(entry.experience),
  );
  const strongRankById = new Map(
    strongFit.map((entry, index) => [entry.experience.id, index]),
  );

  return scored.map((entry): ResumeCoverageDecision => {
    const strongRank = strongRankById.get(entry.experience.id) ?? -1;
    // Keep strongRank === 1 as a compact-only case: only isOlderStrongFit feeds the
    // older-fit guidance path in buildGuidance(...), so guidance starts at strongRank >= 2.
    const isOlderStrongFit =
      entry.careerFamilyFit === "strong" && strongRank >= 2;
    const isDetailedStrongFit =
      entry.careerFamilyFit === "strong" &&
      (entry.experience.isCurrent || strongRank === 0);
    const coversGap =
      entry.careerFamilyFit !== "strong" &&
      coversMeaningfulGap({
        candidate: entry,
        defaultIncluded: defaultIncluded.filter(
          (included) => included.experience.id !== entry.experience.id,
        ),
      });
    let classification: ResumeCoverageClassification;
    const reasons: string[] = [];

    if (isDetailedStrongFit) {
      classification = "detailed";
      reasons.push("closest to the job you want, and recent");
    } else if (entry.careerFamilyFit === "strong") {
      classification = "compact";
      reasons.push("close to the job you want, but older");
    } else if (coversGap) {
      reasons.push("kept so a 6+ month gap in your dates is covered");
      classification = hasUsableWorkHistory(entry.experience)
        ? "compact"
        : "suggested_hidden";
    } else if (
      entry.careerFamilyFit === "weak" &&
      entry.hasGroundedTechnicalEvidence
    ) {
      reasons.push(
        "further from this job, but the technical detail is backed by your saved evidence",
      );
      classification = "compact";
    } else if (entry.careerFamilyFit === "weak") {
      reasons.push(
        "further from this job, with little role-specific detail saved",
      );
      // Aggressive keeps the role visible for continuity; hiding it left the
      // person's real experience off the resume or showed a title with no
      // bullets. Length is settled by bullets, not by dropping the role.
      classification = hasUsableWorkHistory(entry.experience)
        ? "compact"
        : "omitted";
    } else {
      reasons.push("not close to this job and not needed to cover a gap");
      classification = hasUsableWorkHistory(entry.experience)
        ? "compact"
        : "omitted";
    }

    if (coversGap) {
      reasons.push("covers a meaningful work-history gap");
    }

    return {
      profileRecordId: entry.experience.id,
      classification,
      careerFamilyFit: entry.careerFamilyFit,
      reasons,
      reviewGuidance: buildGuidance({
        classification,
        careerFamilyFit: entry.careerFamilyFit,
        coversMeaningfulGap: coversGap,
        isOlderStrongFit,
        tailoringMode: input.searchPreferences.tailoringMode,
      }),
      coversMeaningfulGap: coversGap,
    };
  });
}
