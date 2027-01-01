import {
  resumeImportAnswer,
  type AssistantNeedsView,
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type { ProfileSection } from "../../profile-screen-progress";
import {
  focusProfileRecord,
  openProfileDisclosures,
  profileRecordCardId,
} from "../../background/records/profile-record-focus";
import { getJobFinderScrollBehavior } from "../../../shared/navigation/job-finder-scroll-behavior";

interface ProfileImportSuggestionDestination {
  actionLabel: string;
  /** Null: form answers live only in Needs you (Saved answers). */
  section: ProfileSection | null;
}

const sectionDestination: Record<
  ResumeImportFieldCandidateSummary["target"]["section"],
  ProfileImportSuggestionDestination
> = {
  identity: { actionLabel: "Review in Basics", section: "basics" },
  contact: { actionLabel: "Review in Basics", section: "basics" },
  location: { actionLabel: "Review in Basics", section: "basics" },
  skill: { actionLabel: "Review in Basics", section: "basics" },
  narrative: { actionLabel: "Review in Basics", section: "basics" },
  experience: {
    actionLabel: "Review in Experience",
    section: "experience",
  },
  education: { actionLabel: "Review in Background", section: "background" },
  certification: {
    actionLabel: "Review in Background",
    section: "background",
  },
  link: { actionLabel: "Review in Background", section: "background" },
  project: { actionLabel: "Review in Background", section: "background" },
  language: { actionLabel: "Review in Background", section: "background" },
  proof_point: {
    actionLabel: "Review in Background",
    section: "background",
  },
  search_preferences: {
    actionLabel: "Review in Preferences",
    section: "preferences",
  },
  answer_bank: { actionLabel: "Review in Needs you", section: null },
  application_identity: {
    actionLabel: "Review in Preferences",
    section: "preferences",
  },
  work_eligibility: {
    actionLabel: "Review in Preferences",
    section: "preferences",
  },
};

// Every field a resume suggestion can name, mapped to the control that edits
// it, so Edit this lands on that control. A field missing here fell back to
// the tab button the person was already on, and Edit this did nothing.
const scalarFieldNameByTarget: Record<string, string> = {
  "identity.fullName": "identity.firstName",
  "identity.firstName": "identity.firstName",
  "identity.middleName": "identity.middleName",
  "identity.lastName": "identity.lastName",
  "identity.headline": "identity.headline",
  "identity.summary": "summary.fullSummary",
  "identity.yearsExperience": "identity.yearsExperience",
  "identity.dateOfBirth": "identity.dateOfBirth",
  "identity.citizenshipCountries": "identity.citizenshipCountries",
  "identity.timeZone": "identity.timeZone",
  "contact.email": "identity.email",
  "contact.secondaryEmail": "identity.secondaryEmail",
  "contact.phone": "identity.phone",
  "contact.backupPhone": "identity.backupPhone",
  "contact.linkedinUrl": "identity.linkedinUrl",
  "contact.portfolioUrl": "identity.portfolioUrl",
  "contact.personalWebsiteUrl": "identity.personalWebsiteUrl",
  "contact.githubUrl": "identity.githubUrl",
  "location.currentLocation": "identity.currentCity",
  "location.currentCity": "identity.currentCity",
  "location.currentRegion": "identity.currentRegion",
  "location.currentCountry": "identity.currentCountry",
  "location.streetAddress": "identity.streetAddress",
  "location.postalCode": "identity.postalCode",
  "location.timeZone": "identity.timeZone",
  "search_preferences.compensation": "minimumSalaryUsd",
  "search_preferences.salaryCurrency": "salaryCurrency",
  "narrative.professionalStory": "narrative.professionalStory",
  "narrative.nextChapterSummary": "narrative.nextChapterSummary",
  "narrative.careerTransitionSummary": "narrative.careerTransitionSummary",
  "narrative.differentiators": "narrative.differentiators",
  "narrative.motivationThemes": "narrative.motivationThemes",
  "application_identity.preferredEmail": "applicationIdentity.preferredEmail",
  "application_identity.preferredPhone": "applicationIdentity.preferredPhone",
  "work_eligibility.authorizedWorkCountries":
    "eligibility.authorizedWorkCountries",
  "work_eligibility.preferredRelocationRegions":
    "eligibility.preferredRelocationRegions",
  "work_eligibility.noticePeriodDays": "eligibility.noticePeriodDays",
  "work_eligibility.availableStartDate": "eligibility.availableStartDate",
  "work_eligibility.securityClearance": "eligibility.securityClearance",
  "work_eligibility.workAuthorizationInOwnWords":
    "eligibility.workAuthorizationInOwnWords",
};

/** Controls that carry no form `name` (lists, checkbox groups, selects). */
export const PROFILE_SUGGESTION_FIELD_IDS = {
  targetRoles: "profile-setup-field-search-preferences-target-roles",
  locations: "profile-setup-field-search-preferences-locations",
  workModes: "profile-setup-field-search-preferences-work-modes",
  employmentTypes: "profile-field-search-preferences-employment-types",
  jobFamilies: "profile-field-search-preferences-job-families",
  seniorityLevels: "profile-field-search-preferences-seniority-levels",
  skills: "profile-field-main-skills",
  requiresVisaSponsorship:
    "profile-setup-field-eligibility-requires-visa-sponsorship",
  remoteEligible: "profile-setup-field-eligibility-remote-eligible",
} as const;

const fixedElementIdByTarget: Record<string, string> = {
  "search_preferences.targetRoles": PROFILE_SUGGESTION_FIELD_IDS.targetRoles,
  "search_preferences.locations": PROFILE_SUGGESTION_FIELD_IDS.locations,
  "search_preferences.workModes": PROFILE_SUGGESTION_FIELD_IDS.workModes,
  "search_preferences.employmentTypes":
    PROFILE_SUGGESTION_FIELD_IDS.employmentTypes,
  "search_preferences.jobFamilies": PROFILE_SUGGESTION_FIELD_IDS.jobFamilies,
  "search_preferences.seniorityLevels":
    PROFILE_SUGGESTION_FIELD_IDS.seniorityLevels,
  "skill.skills": PROFILE_SUGGESTION_FIELD_IDS.skills,
  "work_eligibility.requiresVisaSponsorship":
    PROFILE_SUGGESTION_FIELD_IDS.requiresVisaSponsorship,
  "work_eligibility.remoteEligible":
    PROFILE_SUGGESTION_FIELD_IDS.remoteEligible,
};

const FOCUSABLE_SELECTOR =
  'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A group (a fieldset of checkboxes) takes no focus itself; its first control
 * does, so the keyboard lands where the person can change the value.
 */
function focusableWithin(target: HTMLElement): HTMLElement {
  if (!(target instanceof HTMLFieldSetElement)) {
    return target;
  }
  return target.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? target;
}

/**
 * The editor row an imported record is drafted in: its target record, or —
 * for a suggestion that names none — the suggestion's own id
 * (`applyReviewCandidates`). Only experience and education are drafted.
 */
export function getImportSuggestionFormRecordId(
  candidate: ResumeImportFieldCandidateSummary,
): string | null {
  if (candidate.target.key !== "record") {
    return candidate.target.recordId;
  }
  return candidate.target.section === "experience" ||
    candidate.target.section === "education"
    ? (candidate.target.recordId ?? candidate.id)
    : candidate.target.recordId;
}

export function getProfileImportSuggestionDestination(
  candidate: ResumeImportFieldCandidateSummary,
): ProfileImportSuggestionDestination {
  return sectionDestination[candidate.target.section];
}

/**
 * Where to review a suggested form answer: its saved answer in Needs you,
 * found by the key the import saved it under, else Saved answers searched for
 * its question.
 */
export async function getNeedsYouSuggestionPath(
  candidate: ResumeImportFieldCandidateSummary,
): Promise<string> {
  const saved = resumeImportAnswer(candidate.target.key);
  const answer = saved
    ? await window.nestor.needsYou
        .run("get_form_answer_by_key", { key: saved.key })
        .catch(() => null)
    : null;
  const view: AssistantNeedsView = answer
    ? { tab: "saved", focusId: answer.id }
    : { tab: "saved", text: candidate.label };
  return `/job-finder/actions?needs=${encodeURIComponent(JSON.stringify(view))}`;
}

function getExactTarget(
  candidate: ResumeImportFieldCandidateSummary,
  documentRef: Document,
): HTMLElement | null {
  const targetKey = `${candidate.target.section}.${candidate.target.key}`;
  const fixedElementId = fixedElementIdByTarget[targetKey];

  if (fixedElementId) {
    return documentRef.getElementById(fixedElementId);
  }

  const scalarFieldName = scalarFieldNameByTarget[targetKey];
  if (scalarFieldName) {
    return documentRef.querySelector<HTMLElement>(
      `[name="${scalarFieldName}"]`,
    );
  }

  // A review can point to the saved entry even when its original import
  // candidate still carries a fresh id. Follow the Edit button's link first.
  const linkedId = documentRef
    .getElementById(`profile-import-review-${candidate.id}`)
    ?.querySelector('button[aria-controls*="-record-"]')
    ?.getAttribute("aria-controls");
  const cardId =
    linkedId ??
    profileRecordCardId(
      candidate.target.section,
      getImportSuggestionFormRecordId(candidate),
    );
  return cardId ? documentRef.getElementById(cardId) : null;
}

export function focusProfileImportSuggestion(
  candidate: ResumeImportFieldCandidateSummary,
  documentRef: Document = document,
): boolean {
  const destination = getProfileImportSuggestionDestination(candidate);
  const exactTarget = getExactTarget(candidate, documentRef);
  const fallbackTarget = destination.section
    ? documentRef.getElementById(`${destination.section}-tab`)
    : null;
  const target = exactTarget ?? fallbackTarget;

  if (!target) {
    return false;
  }

  if (target instanceof HTMLDetailsElement) {
    focusProfileRecord(target, null);
    return true;
  }

  openProfileDisclosures(target);
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({
      behavior: getJobFinderScrollBehavior(documentRef.defaultView),
      block: "center",
    });
  }
  focusableWithin(target).focus({ preventScroll: true });
  return true;
}
