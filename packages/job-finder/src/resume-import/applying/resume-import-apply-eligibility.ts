import {
  type CandidateProfile,
  type ResumeImportFieldCandidate,
  CandidateWorkEligibilitySchema,
} from "@nestor/contracts";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { toStringArray } from "../workflow/resume-import-common";

export function mergeImportedWorkEligibility(
  current: CandidateProfile["workEligibility"],
  imported: ResolvedResumeImportSelection["scalarFields"]["workEligibility"],
): CandidateProfile["workEligibility"] {
  if (!imported) {
    return current;
  }
  const countries = imported.authorizedWorkCountries;
  const sponsorship = imported.requiresVisaSponsorship;
  return {
    ...current,
    limitedWorkPermissions:
      imported.limitedWorkPermissions &&
      (imported.limitedWorkPermissions.explicit ||
        !current.limitedWorkPermissions?.length)
        ? imported.limitedWorkPermissions.values
        : current.limitedWorkPermissions,
    authorizedWorkCountries:
      countries &&
      (countries.explicit || current.authorizedWorkCountries.length === 0)
        ? countries.values
        : current.authorizedWorkCountries,
    requiresVisaSponsorship:
      sponsorship &&
      (sponsorship.explicit || current.requiresVisaSponsorship === null)
        ? sponsorship.value
        : current.requiresVisaSponsorship,
    // Stated availability only fills an empty answer, as the others do.
    noticePeriodDays:
      imported.noticePeriodDays &&
      (imported.noticePeriodDays.explicit || current.noticePeriodDays === null)
        ? imported.noticePeriodDays.value
        : current.noticePeriodDays,
    availableStartDate:
      imported.availableStartDate &&
      (imported.availableStartDate.explicit ||
        current.availableStartDate === null)
        ? imported.availableStartDate.value
        : current.availableStartDate,
  };
}

export function selectEligibility(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
  {
    candidate,
    confirmedCandidateId,
  }: {
    candidate: ResumeImportFieldCandidate;
    confirmedCandidateId: string | null;
  },
) {
  switch (key) {
    case "work_eligibility.authorizedWorkCountries": {
      const values = uniqueStrings(toStringArray(value));
      if (values.length > 0) {
        selection.scalarFields.workEligibility = {
          ...(selection.scalarFields.workEligibility ?? {}),
          authorizedWorkCountries: {
            values,
            explicit: candidate.id === confirmedCandidateId,
          },
        };
      }
      break;
    }
    case "work_eligibility.limitedWorkPermissions": {
      const parsed =
        CandidateWorkEligibilitySchema.shape.limitedWorkPermissions.safeParse(
          value,
        );
      if (parsed.success && parsed.data?.length) {
        selection.scalarFields.workEligibility = {
          ...selection.scalarFields.workEligibility,
          limitedWorkPermissions: {
            values: parsed.data,
            explicit: candidate.id === confirmedCandidateId,
          },
        };
      }
      break;
    }
    case "work_eligibility.noticePeriodDays":
      selectNoticePeriod(
        value,
        selection,
        candidate.id === confirmedCandidateId,
      );
      break;
    case "work_eligibility.availableStartDate":
      if (typeof value === "string" && value.trim())
        selection.scalarFields.workEligibility = {
          ...(selection.scalarFields.workEligibility ?? {}),
          availableStartDate: {
            value: value.trim(),
            explicit: candidate.id === confirmedCandidateId,
          },
        };
      break;
    case "work_eligibility.requiresVisaSponsorship":
      if (typeof value === "boolean") {
        selection.scalarFields.workEligibility = {
          ...(selection.scalarFields.workEligibility ?? {}),
          requiresVisaSponsorship: {
            value,
            explicit: candidate.id === confirmedCandidateId,
          },
        };
      }
      break;
  }
}

function selectNoticePeriod(
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
  explicit: boolean,
) {
  const days =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/u.test(value.trim())
        ? Number(value.trim())
        : null;
  if (days !== null && Number.isInteger(days) && days >= 0)
    selection.scalarFields.workEligibility = {
      ...(selection.scalarFields.workEligibility ?? {}),
      noticePeriodDays: {
        value: days,
        explicit,
      },
    };
}
