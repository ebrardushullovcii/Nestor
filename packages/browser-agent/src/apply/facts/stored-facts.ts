import { currentCountryTimezone } from "../answers/current-timezone";
import { githubUsername } from "../answers/github-username";
import { phoneCallingCode, phoneLocalNumber } from "../answers/phone-answer";
import type { ApplyAnswer, ApplyAnswerSources } from "../types";
import { confirmedProfile } from "./owner-facts";

interface StoredFact {
  value: string;
  sourceKind: ApplyAnswer["sourceKind"];
  sourceId: string;
  provenanceLabel: string;
  /** Where the fact holds, for the model; the person reads provenanceLabel. */
  scope?: string;
}

/** Sponsorship is read against the countries the person may already work in. */
const SPONSORSHIP_SCOPE =
  "Applies to work in a country outside workEligibility.authorizedWorkCountries. In a listed country the person can work without sponsorship; a limitedWorkPermissions entry or workAuthorizationInOwnWords statement for a country governs that country.";

const RELOCATION_SCOPE =
  "Covers only the places in workEligibility.preferredRelocationRegions when that list is non-empty. General willingness does not confirm a specific date, cost arrangement or other place.";

const REMOTE_SCOPE =
  "Remote work from the country the person lives in for an employer elsewhere; not permission to work from or in other countries.";

export function storedFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
): StoredFact[] {
  void options;
  const profile = confirmedProfile(sources.profile);
  const facts: StoredFact[] = [];
  const add = (
    value: string | null | undefined,
    sourceId: string,
    provenanceLabel: string,
    sourceKind: ApplyAnswer["sourceKind"] = "profile",
    scope?: string,
  ) => {
    const trimmed = value?.trim();
    if (trimmed) {
      facts.push({
        value: trimmed,
        sourceKind,
        sourceId,
        provenanceLabel,
        ...(scope ? { scope } : {}),
      });
    }
  };
  const addRecord = (value: unknown, sourceId: string, label: string): void => {
    if (typeof value === "string" || typeof value === "number") {
      add(String(value), sourceId, label);
    } else if (Array.isArray(value)) {
      value.forEach((entry, index) =>
        addRecord(entry, `${sourceId}.${index}`, label),
      );
    } else if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (key !== "id") addRecord(entry, `${sourceId}.${key}`, label);
      }
    }
  };
  for (const entry of profile.experiences) {
    addRecord(entry, `profile.experiences.${entry.id}`, "your work history");
  }
  for (const entry of profile.education) {
    addRecord(entry, `profile.education.${entry.id}`, "your education");
  }
  addRecord(profile.skills, "profile.skills", "your skills");
  addRecord(profile.skillGroups, "profile.skillGroups", "your skills");
  addRecord(
    profile.spokenLanguages,
    "profile.spokenLanguages",
    "your languages",
  );
  addRecord(
    profile.certifications,
    "profile.certifications",
    "your qualifications",
  );
  addRecord(profile.projects, "profile.projects", "your projects");
  addRecord(
    profile.yearsExperience,
    "profile.yearsExperience",
    "your experience",
  );
  add(profile.timeZone, "profile.timeZone", "your time zone");
  const currentTimezone = currentCountryTimezone(profile);
  if (currentTimezone)
    add(
      currentTimezone.zone,
      currentTimezone.sourceId,
      "the timezone of your current country",
    );
  add(profile.fullName, "profile.fullName", "your name");
  add(profile.headline, "profile.headline", "your headline");
  add(profile.summary, "profile.summary", "your summary");
  add(profile.firstName, "profile.firstName", "your first name");
  add(profile.middleName, "profile.middleName", "your middle name");
  add(profile.lastName, "profile.lastName", "your last name");
  add(
    profile.preferredDisplayName,
    "profile.preferredDisplayName",
    "the name you go by",
  );
  add(
    profile.applicationIdentity.preferredEmail ?? profile.email,
    "profile.email",
    "your email address",
  );
  add(profile.secondaryEmail, "profile.secondaryEmail", "your other email");
  add(
    profile.applicationIdentity.preferredPhone ?? profile.phone,
    "profile.phone",
    "your phone number",
  );
  add(profile.backupPhone, "profile.backupPhone", "your backup phone number");
  add(profile.currentLocation, "profile.currentLocation", "where you live");
  add(
    phoneCallingCode(
      profile.applicationIdentity.preferredPhone ?? profile.phone ?? "",
    ),
    "profile.phone#callingCode",
    "the calling code in your saved international phone number",
  );
  add(
    phoneLocalNumber(
      profile.applicationIdentity.preferredPhone ?? profile.phone ?? "",
    ),
    "profile.phone#localNumber",
    "the local digits in your saved international phone number",
  );
  add(
    phoneCallingCode(profile.backupPhone ?? ""),
    "profile.backupPhone#callingCode",
    "the calling code in your saved backup phone number",
  );
  add(
    phoneLocalNumber(profile.backupPhone ?? ""),
    "profile.backupPhone#localNumber",
    "the local digits in your saved backup phone number",
  );
  add(profile.currentCity, "profile.currentCity", "your city");
  add(profile.currentRegion, "profile.currentRegion", "your region");
  add(
    profile.currentCountry,
    "profile.currentCountry",
    "the country you live in",
  );
  add(profile.streetAddress, "profile.streetAddress", "your street address");
  add(profile.postalCode, "profile.postalCode", "your postal code");
  add(profile.dateOfBirth, "profile.dateOfBirth", "your date of birth");
  profile.citizenshipCountries.forEach((country, index) =>
    add(
      country,
      `profile.citizenshipCountries.${index}`,
      index === 0 ? "your citizenship (passport country)" : "your citizenship",
    ),
  );
  add(
    profile.linkedinUrl,
    "profile.linkedinUrl",
    "your professional profile link",
  );
  add(profile.githubUrl, "profile.githubUrl", "your code profile link");
  add(
    githubUsername(profile.githubUrl),
    "profile.githubUrl#username",
    "the username from your code profile",
  );
  add(profile.portfolioUrl, "profile.portfolioUrl", "your portfolio");
  add(profile.personalWebsiteUrl, "profile.personalWebsiteUrl", "your website");
  for (const link of profile.links) {
    add(link.url, `profile.links.${link.id}`, "a link on your profile");
    // A link may be someone else's repository; only an account link names the person.
    add(
      link.kind === "github"
        ? githubUsername(link.url, { profileOnly: true })
        : null,
      `profile.links.${link.id}#username`,
      "the username from your code profile",
    );
  }
  add(
    profile.workEligibility.workAuthorizationInOwnWords,
    "profile.workEligibility.workAuthorizationInOwnWords",
    "your work authorization",
  );
  if (profile.workEligibility.requiresVisaSponsorship !== null) {
    add(
      profile.workEligibility.requiresVisaSponsorship ? "Yes" : "No",
      "profile.workEligibility.requiresVisaSponsorship",
      "whether you require visa sponsorship",
      "profile",
      SPONSORSHIP_SCOPE,
    );
  }
  if (profile.workEligibility.willingToRelocate !== null) {
    add(
      profile.workEligibility.willingToRelocate ? "Yes" : "No",
      "profile.workEligibility.willingToRelocate",
      "whether you are willing to relocate within your chosen destinations",
      "profile",
      RELOCATION_SCOPE,
    );
  }
  if (profile.workEligibility.willingToTravel !== null) {
    add(
      profile.workEligibility.willingToTravel ? "Yes" : "No",
      "profile.workEligibility.willingToTravel",
      "whether you are willing to travel",
    );
  }
  if (profile.workEligibility.remoteEligible !== null) {
    add(
      profile.workEligibility.remoteEligible ? "Yes" : "No",
      "profile.workEligibility.remoteEligible",
      "whether you can work remotely from home",
      "profile",
      REMOTE_SCOPE,
    );
  }
  if (profile.workEligibility.noticePeriodDays !== null) {
    add(
      String(profile.workEligibility.noticePeriodDays),
      "profile.workEligibility.noticePeriodDays",
      "your notice period in days",
    );
  }
  add(
    profile.workEligibility.availableStartDate,
    "profile.workEligibility.availableStartDate",
    "the date you can start employment (availableStartDate)",
  );
  add(
    profile.workEligibility.securityClearance,
    "profile.workEligibility.securityClearance",
    "your security clearance",
  );
  if (profile.applicationFacts) {
    add(
      profile.applicationFacts.noticePeriod,
      "profile.applicationFacts.noticePeriod",
      "your notice period",
    );
    add(
      profile.applicationFacts.contractB2bPreference,
      "profile.applicationFacts.contractB2bPreference",
      "your contract or B2B preference",
    );
    if (profile.applicationFacts.aiScreeningConsent !== null) {
      add(
        profile.applicationFacts.aiScreeningConsent ? "Yes" : "No",
        "profile.applicationFacts.aiScreeningConsent",
        "your AI screening consent",
      );
    }
    profile.applicationFacts.standingFacts.forEach((fact, index) =>
      add(
        fact,
        `profile.applicationFacts.standingFacts.${index}`,
        "your standing application facts",
      ),
    );
  }
  for (const saved of sources.reusableAnswers) {
    if (saved.needsConfirmation) continue;
    add(
      saved.answer,
      `answerLibrary.${saved.id}`,
      `your saved answer "${saved.label || saved.question}"`,
      "answer_library",
    );
  }
  return facts;
}
