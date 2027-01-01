import {
  type CandidateProfile,
  isFreshStartCandidateProfile,
  hasProfileSetupPlaceholderValue,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

/**
 * A profile an import may fill without asking: the first-run seed with none
 * of the person's own details in it yet. The seed keeps its reserved id after
 * the first import, so the id alone said "fresh" forever: importing again
 * (Replace resume, Import again) overwrote an email the person had changed,
 * dropped a certificate the Assistant had added, and re-added roles they had
 * merged or split, as second cards beside the edited ones.
 */
export function isUntouchedFreshStartProfile(
  profile: CandidateProfile,
): boolean {
  if (!isFreshStartCandidateProfile(profile)) {
    return false;
  }
  const hasOwnText = (value: string | null | undefined) =>
    typeof value === "string" && value.trim().length > 0;
  const hasOwnName =
    hasOwnText(profile.fullName) &&
    !hasProfileSetupPlaceholderValue("fullName", profile.fullName);
  const hasOwnLocation =
    hasOwnText(profile.currentLocation) &&
    !hasProfileSetupPlaceholderValue(
      "currentLocation",
      profile.currentLocation,
    );
  return !(
    hasOwnName ||
    hasOwnLocation ||
    hasOwnText(profile.email) ||
    hasOwnText(profile.secondaryEmail) ||
    hasOwnText(profile.phone) ||
    hasOwnText(profile.backupPhone) ||
    hasOwnText(profile.timeZone) ||
    hasOwnText(profile.streetAddress) ||
    hasOwnText(profile.postalCode) ||
    hasOwnText(profile.dateOfBirth) ||
    profile.citizenshipCountries.length > 0 ||
    profile.experiences.length > 0 ||
    profile.education.length > 0 ||
    profile.certifications.length > 0 ||
    profile.projects.length > 0 ||
    profile.spokenLanguages.length > 0 ||
    profile.skills.length > 0
  );
}

export function isEmptyRecordSection(
  profile: CandidateProfile,
  section: ResumeImportFieldCandidate["target"]["section"],
): boolean {
  switch (section) {
    case "experience":
      return profile.experiences.length === 0;
    case "education":
      return profile.education.length === 0;
    case "certification":
      return profile.certifications.length === 0;
    case "link":
      return profile.links.length === 0;
    case "project":
      return profile.projects.length === 0;
    case "language":
      return profile.spokenLanguages.length === 0;
    default:
      return false;
  }
}
