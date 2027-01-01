import {
  type ExtractProfileFromResumeInput,
  type ResumeProfileExtraction,
  ResumeProfileExtractionSchema,
} from "../../shared";
import { headlineKeywordPattern } from "../constants";
import {
  cleanLine,
  extractAllUrls,
  extractRegexMatch,
  findSectionBodyLinesByAliases,
  splitLines,
  uniqueStrings,
} from "../utils";
import { inferSkillGroups, inferSkills } from "./resume-parser-skills";
import { inferExperienceEntries } from "../experience-import/experience-entry-import";
import {
  buildProfileExtractionNotes,
  inferCertifications,
  inferSpokenLanguages,
} from "./resume-credentials-import";
import { inferEducationEntries } from "./resume-education-import";
import {
  inferGithubUrl,
  inferLinks,
  inferLocations,
  inferPersonalWebsiteUrl,
  inferProfessionalSummary,
  inferSalaryCurrencyFromLocation,
  inferTimeZoneFromLocation,
} from "./resume-profile-contact";
import { inferProjects } from "./resume-project-import";
import { inferYearsExperienceFromEntries } from "./resume-experience-duration";
import {
  inferName,
  normalizeShoutedName,
  parseNameParts,
} from "./resume-header-identity";
import { inferCurrentLocation } from "./resume-header-location";
import {
  inferPhone,
  inferPortfolioUrl,
  inferHeadline,
  inferSummary,
} from "./resume-header-overview";

type BuildDeterministicResumeProfileExtractionOptions = {
  preserveExistingValues?: boolean;
  now?: Date | (() => Date);
};

function resolveNow(input?: Date | (() => Date)): Date {
  if (!input) {
    return new Date();
  }

  return input instanceof Date ? input : input();
}

export function buildDeterministicResumeProfileExtraction(
  input: ExtractProfileFromResumeInput,
  analysisProviderKind: ResumeProfileExtraction["analysisProviderKind"],
  analysisProviderLabel: string,
  options?: BuildDeterministicResumeProfileExtractionOptions,
): ResumeProfileExtraction {
  const preserveExistingValues = options?.preserveExistingValues ?? true;
  const now = resolveNow(options?.now);
  input = {
    ...input,
    resumeText: input.resumeText
      .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
      .replace(/(?<!\w)([*_])([^\n]+?)\1(?!\w)/g, "$2")
      .replace(/^\s*#{1,6}\s+/gm, "")
      .replace(/\b(\d{1,2})\s*\r?\n\s*(\/\d{4})\b/g, "$1$2")
      .replace(/(\p{L})-\s*\r?\n\s*(?=\p{Ll})/gu, "$1"),
  };
  const lines = splitLines(input.resumeText);
  const fullName = normalizeShoutedName(inferName(lines));
  const nameParts = parseNameParts(fullName);
  const experiences = inferExperienceEntries(input.resumeText);
  const headline = inferHeadline(lines, experiences);
  const summary = inferSummary(lines);
  const currentLocation = inferCurrentLocation(lines, fullName);
  const skills = inferSkills(
    input.resumeText,
    preserveExistingValues ? input.existingProfile.skills : [],
  );
  const skillGroups = inferSkillGroups(input.resumeText, skills);
  const personalWebsiteUrl = inferPersonalWebsiteUrl(input.resumeText);
  const portfolioUrl = inferPortfolioUrl(input.resumeText, personalWebsiteUrl);
  const education = inferEducationEntries(input.resumeText);
  const certifications = inferCertifications(input.resumeText);
  const projects = inferProjects(input.resumeText);
  const notes = buildProfileExtractionNotes({
    fullName,
    headline,
    summary,
    currentLocation,
  });
  const parsedYearsExperience = Number.parseInt(
    extractRegexMatch(input.resumeText, /\b\d{1,2}\+?\s+years?\b/i)?.match(
      /\d+/,
    )?.[0] ?? "",
    10,
  );
  const extractedYearsExperience = Number.isNaN(parsedYearsExperience)
    ? inferYearsExperienceFromEntries(experiences, now)
    : parsedYearsExperience;
  const extractedEmail = extractRegexMatch(
    input.resumeText,
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  );
  const extractedPhone = inferPhone(
    input.resumeText,
    preserveExistingValues ? input.existingProfile.phone : null,
  );
  const extractedGithubUrl = inferGithubUrl(input.resumeText);
  const extractedLinkedinUrl =
    extractAllUrls(input.resumeText).find((url) =>
      /^https?:\/\/(?:www\.)?linkedin\.com\//i.test(url),
    ) ?? null;
  const extractedTimeZone = inferTimeZoneFromLocation(currentLocation);
  const extractedSalaryCurrency =
    inferSalaryCurrencyFromLocation(currentLocation);
  const objectiveRoles = findSectionBodyLinesByAliases(lines, [
    "OBJECTIVE",
    "CAREER OBJECTIVE",
  ]).flatMap((line) => {
    const match = line.match(
      /(?:seeking|looking for|objective:)\s+(?:an?\s+)?(.+?)(?:\s+(?:roles?|positions?|jobs?|with|where|at)\b|[.!]|$)/i,
    );
    const role = cleanLine(match?.[1] ?? line);
    return role.length <= 80 && headlineKeywordPattern.test(role) ? [role] : [];
  });
  const extractedTargetRoles =
    objectiveRoles.length > 0
      ? uniqueStrings(objectiveRoles)
      : uniqueStrings(headline ? [headline] : []);
  const targetRoles =
    extractedTargetRoles.length > 0
      ? extractedTargetRoles
      : preserveExistingValues
        ? uniqueStrings(input.existingProfile.targetRoles)
        : [];
  const preferredLocations = currentLocation
    ? uniqueStrings([currentLocation])
    : preserveExistingValues
      ? inferLocations(
          currentLocation,
          input.existingProfile,
          input.existingSearchPreferences,
        )
      : [];

  return ResumeProfileExtractionSchema.parse({
    firstName: preserveExistingValues
      ? (nameParts.firstName ?? input.existingProfile.firstName)
      : nameParts.firstName,
    lastName: preserveExistingValues
      ? (nameParts.lastName ?? input.existingProfile.lastName)
      : nameParts.lastName,
    middleName: preserveExistingValues
      ? (nameParts.middleName ?? input.existingProfile.middleName)
      : nameParts.middleName,
    fullName: preserveExistingValues
      ? (fullName ?? input.existingProfile.fullName)
      : fullName,
    headline: preserveExistingValues
      ? (headline ?? input.existingProfile.headline)
      : headline,
    summary: preserveExistingValues
      ? (summary ?? input.existingProfile.summary)
      : summary,
    currentLocation: preserveExistingValues
      ? (currentLocation ?? input.existingProfile.currentLocation)
      : currentLocation,
    timeZone: preserveExistingValues
      ? (extractedTimeZone ?? input.existingProfile.timeZone)
      : extractedTimeZone,
    salaryCurrency: preserveExistingValues
      ? (extractedSalaryCurrency ??
        input.existingSearchPreferences.salaryCurrency)
      : extractedSalaryCurrency,
    yearsExperience: preserveExistingValues
      ? (extractedYearsExperience ?? input.existingProfile.yearsExperience)
      : extractedYearsExperience,
    email: preserveExistingValues
      ? (extractedEmail ?? input.existingProfile.email)
      : extractedEmail,
    phone: extractedPhone,
    portfolioUrl: preserveExistingValues
      ? (portfolioUrl ?? input.existingProfile.portfolioUrl)
      : portfolioUrl,
    linkedinUrl: preserveExistingValues
      ? (extractedLinkedinUrl ?? input.existingProfile.linkedinUrl)
      : extractedLinkedinUrl,
    githubUrl: preserveExistingValues
      ? (extractedGithubUrl ?? input.existingProfile.githubUrl)
      : extractedGithubUrl,
    personalWebsiteUrl: preserveExistingValues
      ? (personalWebsiteUrl ?? input.existingProfile.personalWebsiteUrl)
      : personalWebsiteUrl,
    professionalSummary: inferProfessionalSummary(
      summary,
      headline,
      skillGroups.highlightedSkills,
    ),
    skillGroups,
    skills,
    targetRoles,
    preferredLocations,
    experiences,
    education,
    certifications,
    links: inferLinks(input.resumeText),
    projects,
    spokenLanguages: inferSpokenLanguages(input.resumeText),
    analysisProviderKind,
    analysisProviderLabel,
    notes,
  });
}
