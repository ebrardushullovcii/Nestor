import type {
  AssetStatus,
  CandidateProfile,
  ProfileSetupState,
} from "@nestor/contracts";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import type {
  BadgeTone,
  BooleanSelectValue,
  CertificationFormEntry,
  EducationFormEntry,
  ExperienceFormEntry,
  LanguageFormEntry,
  LinkFormEntry,
  ProjectFormEntry,
} from "./job-finder-types";

/** "Nov 2, 1:08 PM": the shared wording (`format-date`). */
function formatTimestamp(timestamp: string): string {
  return formatDateTime(timestamp);
}

/** "Nov 2", with the year only outside this year. */
export function formatDateOnly(timestamp: string): string {
  return formatDate(timestamp);
}

/**
 * Title-case a stored identifier for the **one** context that is allowed to
 * show one: a `label-mono-xs` row inside a Technical details disclosure, where
 * the reader has deliberately opened a technical view and the exact stored
 * value is the point.
 *
 * It is not a copy function. It has no vocabulary behind it — it uppercases
 * whatever it is handed — so every use outside that context prints a stored
 * enum value as user copy. Round-nine review (RC-03) found it called 53 times
 * across 23 files, producing "Required human input", "Site login required",
 * "Awaiting Review" and, as the heading of every Assistant proposal card,
 * "Replace Section Bullets".
 *
 * The replacement is an exhaustive `Record<Enum, string>` copy table per
 * enum, typed so a new variant fails typecheck instead of reaching a screen.
 *
 * @deprecated Outside a Technical details disclosure. Use a copy table.
 */
export function formatStatusLabel(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/-/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

export function formatResumeAnalysisSummary(
  profile: CandidateProfile,
): string | null {
  const analyzedAt = profile.baseResume.lastAnalyzedAt;

  if (!analyzedAt) {
    return null;
  }

  return `Profile suggestions refreshed from your resume on ${formatTimestamp(analyzedAt)}.`;
}

export function getAssetTone(status: AssetStatus): BadgeTone {
  switch (status) {
    case "ready":
      return "positive";
    case "generating":
    case "queued":
      return "active";
    case "failed":
      return "critical";
    default:
      return "muted";
  }
}

export function joinListInput(values: readonly string[]): string {
  return values.join("\n");
}

export function parseListInput(value: string | null | undefined): string[] {
  // RHF watch()/getValues() can briefly return undefined while a sibling field
  // updates; treating that as an empty list keeps setup renders crash-free.
  if (typeof value !== "string" || value.length === 0) {
    return [];
  }

  return value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

// Role-family fields advertise comma-separated input in their placeholders, so
// they need one token parser that accepts both separators. Everything else in
// the profile editor stays line-based on purpose; do not reuse this parser for
// newline-only list fields.
export function parseTokenListInput(value: string): string[] {
  return value
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function buildFullName(parts: {
  firstName: string;
  middleName: string;
  lastName: string;
}): string {
  return [parts.firstName, parts.middleName, parts.lastName]
    .map((value) => value.trim())
    .filter(Boolean)
    .join(" ");
}

export function booleanToSelect(value: boolean | null): BooleanSelectValue {
  if (value === true) {
    return "yes";
  }

  if (value === false) {
    return "no";
  }

  return "";
}

export function selectToBoolean(value: BooleanSelectValue): boolean | null {
  if (value === "yes") {
    return true;
  }

  if (value === "no") {
    return false;
  }

  return null;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "—";
  }

  if (ms < 1000) {
    return "<1s";
  }

  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }

  return `${seconds}s`;
}

export function parseRequiredNonNegativeInteger(value: string): number | null {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return null;
  }

  const parsedValue = Number(trimmedValue);

  if (!Number.isInteger(parsedValue) || parsedValue < 0) {
    return null;
  }

  return parsedValue;
}

export function toExperienceFormEntries(
  profile: CandidateProfile,
): ExperienceFormEntry[] {
  return profile.experiences.map((experience) => ({
    id: experience.id,
    companyName: experience.companyName ?? "",
    companyUrl: experience.companyUrl ?? "",
    title: experience.title ?? "",
    employmentType: experience.employmentType ?? "",
    location: experience.location ?? "",
    workMode: experience.workMode ?? [],
    startDate: experience.startDate ?? "",
    endDate: experience.endDate ?? "",
    isCurrent: experience.isCurrent,
    summary: experience.summary ?? "",
    achievements: joinListInput(experience.achievements),
    skills: joinListInput(experience.skills),
    domainTags: joinListInput(experience.domainTags),
    peopleManagementScope: experience.peopleManagementScope ?? "",
    ownershipScope: experience.ownershipScope ?? "",
    sourceCandidateId: null,
    sourceCandidateFingerprint: null,
  }));
}

export function getDefaultProfileRoute(
  profileSetupState: ProfileSetupState,
  options?: { forceFullProfile?: boolean },
): "/job-finder/profile" | "/job-finder/profile/setup" {
  if (
    profileSetupState.status === "not_started" &&
    !options?.forceFullProfile
  ) {
    return "/job-finder/profile/setup";
  }

  return "/job-finder/profile";
}

export function toEducationFormEntries(
  profile: CandidateProfile,
): EducationFormEntry[] {
  return profile.education.map((education) => ({
    id: education.id,
    schoolName: education.schoolName ?? "",
    degree: education.degree ?? "",
    fieldOfStudy: education.fieldOfStudy ?? "",
    location: education.location ?? "",
    startDate: education.startDate ?? "",
    endDate: education.endDate ?? "",
    summary: education.summary ?? "",
    sourceCandidateId: null,
    sourceCandidateFingerprint: null,
  }));
}

export function toCertificationFormEntries(
  profile: CandidateProfile,
): CertificationFormEntry[] {
  return profile.certifications.map((certification) => ({
    id: certification.id,
    name: certification.name ?? "",
    issuer: certification.issuer ?? "",
    issueDate: certification.issueDate ?? "",
    expiryDate: certification.expiryDate ?? "",
    credentialUrl: certification.credentialUrl ?? "",
  }));
}

export function toLinkFormEntries(profile: CandidateProfile): LinkFormEntry[] {
  return profile.links.map((link) => ({
    id: link.id,
    label: link.label ?? "",
    url: link.url ?? "",
    kind: link.kind ?? "",
  }));
}

export function toProjectFormEntries(
  profile: CandidateProfile,
): ProjectFormEntry[] {
  return profile.projects.map((project) => ({
    id: project.id,
    name: project.name,
    projectType: project.projectType ?? "",
    summary: project.summary ?? "",
    role: project.role ?? "",
    skills: joinListInput(project.skills),
    outcome: project.outcome ?? "",
    projectUrl: project.projectUrl ?? "",
    repositoryUrl: project.repositoryUrl ?? "",
    caseStudyUrl: project.caseStudyUrl ?? "",
  }));
}

export function toLanguageFormEntries(
  profile: CandidateProfile,
): LanguageFormEntry[] {
  return profile.spokenLanguages.map((language) => ({
    id: language.id,
    language: language.language,
    proficiency: language.proficiency ?? "",
    interviewPreference: language.interviewPreference,
    notes: language.notes ?? "",
  }));
}
