import {
  applyCompensationPreferenceChange,
  CandidateProfessionalSummarySchema,
  CandidateProfileSchema,
  CandidateWorkEligibilitySchema,
  JobSearchPreferencesSchema,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupState,
} from "@nestor/contracts";

import { normalizeSearchPreferences } from "../../shared/search-preferences";

// Clearing an identity fact leaves it empty (null). Instructional placeholder
// strings must never be re-persisted as candidate facts; UI surfaces render
// their own placeholders for missing values.
function isNonClearableIdentityField(key: string): boolean {
  return key === "yearsExperience";
}

function getClearedStructuredFieldValue(currentValue: unknown): unknown {
  if (Array.isArray(currentValue)) {
    return [];
  }

  return null;
}

function clearProfileRecordValue(
  profile: CandidateProfile,
  domain: ProfileSetupState["reviewItems"][number]["target"]["domain"],
  recordId: string | null,
): CandidateProfile {
  if (!recordId) {
    return profile;
  }

  switch (domain) {
    case "experience":
      return CandidateProfileSchema.parse({
        ...profile,
        experiences: profile.experiences.filter(
          (record) => record.id !== recordId,
        ),
      });
    case "education":
      return CandidateProfileSchema.parse({
        ...profile,
        education: profile.education.filter((record) => record.id !== recordId),
      });
    case "certification":
      return CandidateProfileSchema.parse({
        ...profile,
        certifications: profile.certifications.filter(
          (record) => record.id !== recordId,
        ),
      });
    case "project":
      return CandidateProfileSchema.parse({
        ...profile,
        projects: profile.projects.filter((record) => record.id !== recordId),
      });
    case "link":
      return CandidateProfileSchema.parse({
        ...profile,
        links: profile.links.filter((record) => record.id !== recordId),
      });
    case "language":
      return CandidateProfileSchema.parse({
        ...profile,
        spokenLanguages: profile.spokenLanguages.filter(
          (record) => record.id !== recordId,
        ),
      });
    case "proof_point":
      return CandidateProfileSchema.parse({
        ...profile,
        proofBank: profile.proofBank.filter((record) => record.id !== recordId),
      });
    default:
      return profile;
  }
}

type ReviewItem = ProfileSetupState["reviewItems"][number];

export function clearReviewTarget(
  targetItem: ReviewItem,
  nextProfile: CandidateProfile,
  nextSearchPreferences: JobSearchPreferences,
) {
  if (targetItem.target.domain === "identity") {
    if (targetItem.target.key === "contactPath") {
      nextProfile = CandidateProfileSchema.parse({
        ...nextProfile,
        email: null,
        phone: null,
      });
    } else {
      if (isNonClearableIdentityField(targetItem.target.key)) {
        throw new Error(
          "Years of experience cannot be cleared. Edit the value instead.",
        );
      }

      const key = targetItem.target.key as keyof CandidateProfile;

      nextProfile = CandidateProfileSchema.parse({
        ...nextProfile,
        [key]: Array.isArray(nextProfile[key]) ? [] : null,
      });
    }
  } else if (targetItem.target.domain === "search_preferences") {
    const key = targetItem.target.key as keyof JobSearchPreferences;
    if (key === "salaryCurrency") {
      nextSearchPreferences = normalizeSearchPreferences(
        JobSearchPreferencesSchema.parse({
          ...nextSearchPreferences,
          salaryCurrency: null,
          compensation: applyCompensationPreferenceChange(
            nextSearchPreferences.compensation,
            { currency: null, currencyStatus: "needs_clarification" },
          ),
        }),
      );
    } else if (key === "compensation") {
      nextSearchPreferences = normalizeSearchPreferences(
        JobSearchPreferencesSchema.parse({
          ...nextSearchPreferences,
          minimumSalaryUsd: null,
          targetSalaryUsd: null,
          salaryCurrency: null,
          compensation: {
            minimum: null,
            maximum: null,
            interval: "year",
            currency: null,
            currencyStatus: "needs_clarification",
          },
        }),
      );
    } else {
      const currentValue = nextSearchPreferences[key];
      const clearedValue = Array.isArray(currentValue)
        ? []
        : typeof currentValue === "number"
          ? null
          : null;

      nextSearchPreferences = normalizeSearchPreferences(
        JobSearchPreferencesSchema.parse({
          ...nextSearchPreferences,
          [key]: clearedValue,
        }),
      );
    }
  } else if (targetItem.target.domain === "work_eligibility") {
    const currentValue =
      nextProfile.workEligibility[
        targetItem.target.key as keyof CandidateProfile["workEligibility"]
      ];
    nextProfile = CandidateProfileSchema.parse({
      ...nextProfile,
      workEligibility: CandidateWorkEligibilitySchema.parse({
        ...nextProfile.workEligibility,
        [targetItem.target.key]: getClearedStructuredFieldValue(currentValue),
      }),
    });
  } else if (targetItem.target.domain === "professional_summary") {
    const currentValue =
      nextProfile.professionalSummary[
        targetItem.target.key as keyof CandidateProfile["professionalSummary"]
      ];
    nextProfile = CandidateProfileSchema.parse({
      ...nextProfile,
      professionalSummary: CandidateProfessionalSummarySchema.parse({
        ...nextProfile.professionalSummary,
        [targetItem.target.key]: getClearedStructuredFieldValue(currentValue),
      }),
    });
  } else if (targetItem.target.domain === "narrative") {
    const currentValue =
      nextProfile.narrative[
        targetItem.target.key as keyof CandidateProfile["narrative"]
      ];
    nextProfile = CandidateProfileSchema.parse({
      ...nextProfile,
      narrative: {
        ...nextProfile.narrative,
        [targetItem.target.key]: getClearedStructuredFieldValue(currentValue),
      },
    });
  } else if (targetItem.target.domain === "application_identity") {
    const currentValue =
      nextProfile.applicationIdentity[
        targetItem.target.key as keyof CandidateProfile["applicationIdentity"]
      ];
    nextProfile = CandidateProfileSchema.parse({
      ...nextProfile,
      applicationIdentity: {
        ...nextProfile.applicationIdentity,
        [targetItem.target.key]: getClearedStructuredFieldValue(currentValue),
      },
    });
  } else {
    nextProfile = clearProfileRecordValue(
      nextProfile,
      targetItem.target.domain,
      targetItem.target.recordId,
    );
  }

  return { nextProfile, nextSearchPreferences };
}
