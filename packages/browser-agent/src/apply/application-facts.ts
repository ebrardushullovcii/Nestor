import {
  formatProofBankForModel,
  normalizeFormQuestionPrompt,
  normalizeProofEntityName,
  preserveTechnologyTokens,
  savedQuestionMatches,
  type CandidateReusableAnswer,
} from "@nestor/contracts";
import { candidateZoneOffsets } from "../shared-eligibility";
import { questionLabel, questionPrompt } from "./question-text";

import { currentCountryTimezone } from "./current-timezone";
import { fieldNamesAnotherPerson, githubUsername } from "./github-username";
import { requiresSavedNationalityAnswer } from "./person-nationality";
import {
  phoneCallingCode,
  phoneCountryPicker,
  phoneLocalNumber,
} from "./phone-answer";
import { workEligibilityForModel } from "../search/listing-fit-person";
import type {
  ApplyAnswer,
  ApplyAnswerSources,
  ApplyFormControl,
} from "./types";

export const RESIDENCE_COUNTRY_LABELS: readonly string[] = [
  "country",
  "country of residence",
  "residence country",
  "current country",
  "what country are you based in",
  "what is your current country of residence",
];
export const PROFILE_TEXT_FIELD_LABELS: Record<string, readonly string[]> = {
  "profile.summary": ["summary", "professional summary"],
  "profile.headline": ["headline", "professional headline"],
};
export function applicantContactGroup(control: ApplyFormControl): boolean {
  // Section names describe layout, not the person a leaf question refers to.
  // Reference/supervisor exclusions inspect the whole ancestry and still win.
  return (
    !fieldNamesAnotherPerson(control) &&
    !/\b(?:former|previous|maiden|birth)\b/iu.test(
      `${control.sectionPath?.join(" ") ?? ""} ${control.groupLabel} ${control.hint ?? ""} ${control.placeholder}`,
    )
  );
}
/** A typed applicant-country reading or an explicit residence label. */
export function isExplicitResidenceCountryControl(
  control: ApplyFormControl,
): boolean {
  const label = normalizeFormQuestionPrompt(control.label);
  return (
    ((label !== "country" &&
      RESIDENCE_COUNTRY_LABELS.includes(label) &&
      applicantContactGroup(control)) ||
      (control.answerTags?.kind === "residence_country" &&
        control.answerTags.sourceId === "profile.currentCountry")) &&
    !fieldNamesAnotherPerson(control) &&
    !requiresSavedNationalityAnswer(control.label) &&
    control.asksHiringCountry !== true
  );
}

/** Empty strings and lists carry no evidence; preserve explicit unknown, No and zero. */
export function serializeApplicationData(
  value: Record<string, unknown> | readonly unknown[],
): string {
  return JSON.stringify(value, (key, entry: unknown) =>
    key === "approvalMode" ||
    key === "humanReviewRequired" ||
    entry === "" ||
    (Array.isArray(entry) && entry.length === 0)
      ? undefined
      : entry,
  );
}

/**
 * Saved records, including marked suggestions, with this application's own
 * answers and exact visible questions first. Nothing is dropped for length:
 * a missing saved answer is a question asked again.
 */
export function relevantSavedAnswers(
  answers: readonly CandidateReusableAnswer[],
  questions: readonly string[] = [],
): CandidateReusableAnswer[] {
  const normalized = questions.map(normalizeFormQuestionPrompt);
  const words = new Set(
    normalized.flatMap((question) =>
      question.split(" ").filter((word) => word.length > 3),
    ),
  );
  const score = (answer: CandidateReusableAnswer) => {
    const question = normalizeFormQuestionPrompt(answer.question);
    return (
      (answer.id.startsWith("application_") ? 10000 : 0) +
      (normalized.includes(question) ? 1000 : 0) +
      question.split(" ").filter((word) => words.has(word)).length
    );
  };
  return [...answers].sort((left, right) => score(right) - score(left));
}

/**
 * The person's facts for one application, as the model reads them (ADR 0041).
 *
 * The model gets everything Job Finder knows about the person in one place and
 * answers the form from it; no rule picks an answer per field. Saved expected
 * pay describes their application preference, not their current pay or history.
 */
export function applicationFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  return {
    ...applicationOwnerFacts(sources),
    savedAnswers: applicationSavedAnswers(sources.reusableAnswers),
    ...applicationJobFacts(sources, options),
    applicationHistory: sources.history ?? { applications: [], tracker: [] },
  };
}

export function applicationSavedAnswers(
  answers: readonly CandidateReusableAnswer[],
) {
  return answers.map(({ id, ...saved }) => ({
    ...saved,
    storedFactId: `answerLibrary.${id}`,
  }));
}

/** Keep the owner record and its scalar catalog on the same confirmed rows. */
function confirmedProfile(profile: ApplyAnswerSources["profile"]) {
  return {
    ...profile,
    experiences: profile.experiences.filter((entry) => !entry.isDraft),
    education: profile.education.filter((entry) => !entry.isDraft),
    certifications: profile.certifications.filter((entry) => !entry.isDraft),
    links: profile.links.filter((entry) => !entry.isDraft),
  };
}

/** True when a record holds at least one non-null, non-empty value. */
function hasPopulatedFields(value: Record<string, unknown> | undefined): boolean {
  if (!value) return false;
  return Object.values(value).some((entry) => {
    if (entry === null || entry === undefined || entry === "") return false;
    if (Array.isArray(entry)) return entry.length > 0;
    if (typeof entry === "object")
      return hasPopulatedFields(entry as Record<string, unknown>);
    return true;
  });
}

export function applicationOwnerFacts(sources: ApplyAnswerSources) {
  const profile = confirmedProfile(sources.profile);
  const {
    baseResume,
    professionalSummary,
    narrative,
    answerBank: rawAnswerBank,
    links: profileLinks,
    applicationIdentity,
    skillGroups,
    ...profileFacts
  } = profile;
  const links = {
    professionalProfile: profile.linkedinUrl,
    codeProfile: profile.githubUrl,
    portfolio: profile.portfolioUrl,
    website: profile.personalWebsiteUrl,
    other: profileLinks,
  };
  const filteredAnswerBank = {
    ...rawAnswerBank,
    customAnswers: rawAnswerBank.customAnswers.filter(
      (answer) => !answer.needsConfirmation,
    ),
  };
  const primaryEmail =
    profile.applicationIdentity.preferredEmail ?? profile.email;
  const primaryPhone =
    profile.applicationIdentity.preferredPhone ?? profile.phone;
  const phoneFact = (value: string | null | undefined) => {
    const number = value?.trim();
    if (!number) return null;
    return {
      number,
      callingCode: phoneCallingCode(number),
      localNumber: phoneLocalNumber(number),
    };
  };
  const primaryPhoneFact = phoneFact(primaryPhone);
  const backupPhoneFact = phoneFact(profile.backupPhone);
  const formattedProofBank = formatProofBankForModel(profile);
  const confirmedEmployers = new Set(
    profile.experiences
      .map((entry) => normalizeProofEntityName(entry.companyName))
      .filter(Boolean),
  );
  const hasMultiSourceWorkHistory =
    confirmedEmployers.size > 1 ||
    profile.projects.length > 1 ||
    (confirmedEmployers.size >= 1 && profile.projects.length > 0);
  const contactFacts = {
    fullName: profile.fullName,
    firstName: profile.firstName,
    middleName: profile.middleName,
    lastName: profile.lastName,
    preferredName: profile.preferredDisplayName,
    email: primaryEmail,
    secondaryEmail: profile.secondaryEmail,
    phone: primaryPhoneFact,
    backupPhone: backupPhoneFact,
    urls: {
      portfolio: profile.portfolioUrl,
      website: profile.personalWebsiteUrl,
      professionalProfile: profile.linkedinUrl,
      codeProfile: profile.githubUrl,
      other: profile.links
        .filter(
          (link): link is typeof link & { url: string } =>
            typeof link.url === "string" &&
            link.url.trim().length > 0,
        )
        .map((link) => ({
          label: link.label,
          kind: link.kind,
          url: link.url,
        })),
    },
  };
  return {
    contactFacts,
    ...profileFacts,
    ...(hasPopulatedFields(applicationIdentity) ? { applicationIdentity } : {}),
    ...(hasPopulatedFields(filteredAnswerBank)
      ? { answerBank: filteredAnswerBank }
      : {}),
    originalResume: {
      label: "Original imported resume",
      text: baseResume.textContent,
    },
    name: {
      full: profile.fullName,
      first: profile.firstName,
      middle: profile.middleName,
      last: profile.lastName,
      preferred: profile.preferredDisplayName,
    },
    email: primaryEmail,
    secondaryEmail: profile.secondaryEmail,
    phone: primaryPhone,
    backupPhone: profile.backupPhone,
    phoneFacts: {
      primary: primaryPhoneFact,
      backup: backupPhoneFact,
    },
    location: {
      current: profile.currentLocation,
      city: profile.currentCity,
      region: profile.currentRegion,
      country: profile.currentCountry,
      timeZone: profile.timeZone,
      ...candidateZoneOffsets(profile.timeZone),
    },
    postalAddress: {
      street: profile.streetAddress,
      city: profile.currentCity,
      region: profile.currentRegion,
      postalCode: profile.postalCode,
      country: profile.currentCountry,
    },
    ...(hasPopulatedFields(links) ? { links } : {}),
    headline: profile.headline,
    summary: profile.summary,
    ...(hasPopulatedFields(professionalSummary) ? { professionalSummary } : {}),
    ...(hasPopulatedFields(narrative) ? { narrative } : {}),
    targetRoles: profile.targetRoles,
    preferredLocations: profile.locations,
    preferences: sources.preferences
      ? (({ approvalMode: _legacy, ...preferences }) => {
          void _legacy;
          return preferences;
        })(sources.preferences)
      : undefined,
    // EverAI #726: the model read taxBasis here, found no conversion rule
    // beside it, and asked for a gross band the person's saved answer covered.
    ...(sources.preferences?.compensation
      ? {
          compensationGuidance:
            "preferences.compensation holds the person's pay figures and their tax basis only. How to answer a field on another tax basis, in bands or in another currency is in savedAnswers, standingFacts or taskGuidance when the person gave it; read those before deciding there is no rule.",
        }
      : {}),
    yearsExperience: profile.yearsExperience,
    workEligibility: workEligibilityForModel(profile.workEligibility),
    eligibilityInterpretation: [
      "requiresVisaSponsorship is about work outside authorizedWorkCountries. In a country listed in authorizedWorkCountries the person can work without sponsorship, so a sponsorship question for that country is answered No. For any other country use requiresVisaSponsorship, a newer confirmed saved answer within its scope or workAuthorizationInOwnWords; ask the person if none settles it. Never select a work-authorization or sponsorship choice whose wording explicitly asserts citizenship, permanent residency, green card, or domestic legal work authorization in a specific country (for example, 'No — I am authorized to work in the United States (e.g., U.S. citizen, green card holder)') unless authorizedWorkCountries or citizenshipCountries actually includes that country, even if a saved answer says No for remote-from-home sponsorship.",
      ...(profile.workEligibility.limitedWorkPermissions?.length
        ? [
            "Limited permissions establish present authorization only within their country and stated conditions. requiresFutureSponsorship describes future work, not a blanket answer for this application. Compare the job type, hours and dates with the permit. Use a newer confirmed answer that explicitly updates a condition within its scope, comparing savedAt for applicable answers. A general answer does not lift a specific limit. Ask the person only if authorization or sponsorship remains unresolved.",
          ]
        : []),
    ].join(" "),
    spokenLanguages: profile.spokenLanguages,
    ...(profile.spokenLanguages.length > 0
      ? {
          spokenLanguagesGuidance:
            "spokenLanguages lists every language the person speaks, native languages included, each with its recorded level. When a form asks which languages the person speaks, give all of them, not only the posting's language.",
        }
      : {}),
    skills: profile.skills,
    ...(hasPopulatedFields(skillGroups) ? { skillGroups } : {}),
    writtenAnswerGuidance:
      "For open-text employer questions and cover letters, answer directly in plain human prose without echoing the question stem ('I want to join X because...', 'What draws me to X is...'). Connect concrete recorded work and results to a specific problem in this posting rather than recapping the resume or posting. Keep tense consistent (past for ended roles and completed projects, present for ongoing duties), keep exact spoken-language levels clear when relevant, describe each employer's industry only as the person's data shows it (never imply target-industry experience without support, and state same-field work plainly), and skip canned essay closings ('This experience showed me...', 'I would welcome the opportunity...').",
    ...(hasMultiSourceWorkHistory || formattedProofBank.length > 0
      ? {
          attributionGuidance:
            "Keep every achievement, metric, and project explicitly bound to its owning employer or personal project from experiences, projects, or proofBank[].provenance. Within a passage about one employer or project, name it once naturally rather than repeating 'At [Employer], I...' on every sentence; when combining achievements from different employers or personal projects in the same answer, paragraph, or sentence, name each employer or project explicitly in its own clause instead of letting an earlier employer opening or a system/product phrase stand in for the second employer.",
        }
      : {}),
    proofBank: formattedProofBank,
    experiences: profile.experiences,
    education: profile.education,
    certifications: profile.certifications,
    projects: profile.projects,
  };
}

const RESUME_SKILLS_HEADING_PATTERN =
  /^(?:core\s+|technical\s+|key\s+)?skills(?:\s*(?:&|and)\s*(?:technologies|tools|competencies))?(?:\s*[:—-]\s*(.*))?$/iu;

const RESUME_OTHER_SECTION_PATTERN =
  /^(?:work\s+)?(?:experience|employment|education|projects?|selected\s+projects?|summary|professional\s+summary|profile|certifications?|licenses?|awards?|publications?|spoken\s+languages|languages|references|interests|activities|volunteer(?:ing)?)\s*:?$/iu;

export function extractResumeSkillsFromText(
  resumeText: string | null | undefined,
): string[] {
  if (!resumeText?.trim()) return [];
  const lines = resumeText.split(/\r?\n/u);
  const seen = new Set<string>();
  const skills: string[] = [];
  const addLine = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const withoutPrefix = trimmed.replace(/^[A-Za-z0-9 &/+()-]{2,40}:\s*/u, "");
    for (const part of withoutPrefix.split(/[,;•·|]+/u)) {
      const cleaned = part.replace(/^[-*–—\s]+|[-*–—\s]+$/gu, "").trim();
      if (!cleaned || cleaned.length > 80) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      skills.push(cleaned);
    }
  };
  let inSkills = false;
  let capturedLines = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inSkills && capturedLines > 0) inSkills = false;
      continue;
    }
    const headingMatch = RESUME_SKILLS_HEADING_PATTERN.exec(line);
    if (headingMatch) {
      inSkills = true;
      const inline = headingMatch[1]?.trim();
      if (inline) {
        addLine(inline);
        capturedLines += 1;
      }
      continue;
    }
    if (!inSkills) continue;
    if (RESUME_OTHER_SECTION_PATTERN.test(line)) {
      inSkills = false;
      continue;
    }
    // Stop if we hit a dated experience header or long prose paragraph.
    if (
      line.length > 260 ||
      /\b(?:19|20)\d{2}\s*[-–—]\s*(?:(?:19|20)\d{2}|present|current)\b/iu.test(
        line,
      )
    ) {
      inSkills = false;
      continue;
    }
    addLine(line);
    capturedLines += 1;
    if (capturedLines >= 12) inSkills = false;
  }
  return skills;
}

export function applicationJobFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  const attachedSkills = sources.selectedResume?.skills?.length
    ? sources.selectedResume.skills
    : extractResumeSkillsFromText(sources.resumeText);
  const sameTextAsOriginalResume =
    Boolean(sources.resumeText) &&
    sources.resumeText === sources.profile.baseResume.textContent;
  return {
    attachedResume: {
      label:
        sources.selectedResume?.source === "tailored_export"
          ? "Selected tailored resume attachment submitted with this application. Keep skill, technology, and experience form answers consistent with this submitted resume alongside Profile while keeping core identity, employer names, dates, education, work authorization, and contact facts exact from Profile and saved answers."
          : sameTextAsOriginalResume
            ? "Selected resume attachment submitted with this application (exact same text as originalResume.text in the applicant facts above)."
            : "Selected resume attachment submitted with this application",
      ...sources.selectedResume,
      ...(attachedSkills.length > 0 ? { skills: attachedSkills } : {}),
      ...(sameTextAsOriginalResume
        ? { sameTextAsOriginalResume: true }
        : { text: sources.resumeText }),
    },
    payDisclosure: options.payDisclosed,
    listingDiscovery: sources.listingDiscovery,
    taskGuidance: sources.taskInstructions,
    applicationAutomationMode: sources.applicationAutomationMode,
    ...(sources.employerPacing
      ? { employerPacing: sources.employerPacing }
      : {}),
    ...(sources.siteQuotaCooldown
      ? { siteQuotaCooldown: sources.siteQuotaCooldown }
      : {}),
  };
}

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

/**
 * The answer the person saved for this exact question, when there is one.
 * A radio or checkbox group asks its question in the group label.
 */
export function savedAnswerForQuestion(
  control: ApplyFormControl,
  reusableAnswers: readonly CandidateReusableAnswer[],
  controls?: readonly ApplyFormControl[],
): CandidateReusableAnswer | null {
  if (control.credentialRole) return null;
  const prompt = questionPrompt;
  const key = (value: string) =>
    normalizeFormQuestionPrompt(preserveTechnologyTokens(value));
  const rawPrompt = prompt(control);
  const context = `${control.placeholder} ${control.hint ?? ""}`;
  const target = key(rawPrompt);
  const usable = reusableAnswers.filter((saved) => !saved.needsConfirmation);
  const unique = (matches: CandidateReusableAnswer[]) => {
    const local = matches.filter((saved) =>
      saved.id.startsWith("application_"),
    );
    const answers = local.length ? local : matches;
    return new Set(answers.map((saved) => saved.answer.trim())).size === 1
      ? (answers[0] ?? null)
      : null;
  };
  const group = (candidate: ApplyFormControl) =>
    (candidate.kind === "radio" ||
      candidate.answerControlType === "multi_choice") &&
    candidate.choiceGroupKey
      ? `choice:${candidate.choiceGroupKey}`
      : candidate.ref;
  const phonePicker = phoneCountryPicker(control, controls ?? []);
  const visible = (controls ?? []).filter(
    (candidate) =>
      candidate.visible && !candidate.disabled && candidate !== phonePicker,
  );
  if (
    controls &&
    new Set(
      visible
        .filter((candidate) => key(prompt(candidate)) === target)
        .map(group),
    ).size !== 1
  )
    return null;
  const exact = usable.filter(
    (saved) =>
      key(saved.question) === target &&
      savedQuestionMatches(saved.question, rawPrompt, saved.answer, context),
  );
  if (exact.length || control.repeatedQuestion) return unique(exact);
  // Extra instructions and outer subjects are part of the saved question.
  // A shorter legacy label can still be proposed through the independent
  // whole-question checker; it cannot grant literal reuse here.
  if (key(rawPrompt) !== key(questionLabel(control))) return null;
  const semantic = usable.filter((saved) => {
    if (!savedQuestionMatches(saved.question, rawPrompt, saved.answer, context))
      return false;
    if (!controls) return !control.groupLabel.trim();
    const direct = visible.filter(
      (candidate) => key(prompt(candidate)) === key(saved.question),
    );
    const targets = direct.length
      ? direct
      : visible.filter(
          (candidate) =>
            !candidate.repeatedQuestion &&
            savedQuestionMatches(
              saved.question,
              prompt(candidate),
              saved.answer,
              `${candidate.placeholder} ${candidate.hint ?? ""}`,
            ),
        );
    const groups = new Set(targets.map(group));
    return groups.size === 1 && groups.has(group(control));
  });
  if (semantic.length) return unique(semantic);
  // Layout ancestors do not change an unambiguous leaf question. Reference
  // sections and repeated questions never acquire this fallback.
  if (
    !control.repeatedQuestion &&
    !fieldNamesAnotherPerson(control) &&
    controls
  )
    return unique(
      usable.filter((saved) => {
        if (
          !savedQuestionMatches(
            saved.question,
            control.label,
            saved.answer,
            context,
          )
        )
          return false;
        const targets = visible.filter((candidate) =>
          savedQuestionMatches(
            saved.question,
            candidate.label,
            saved.answer,
            `${candidate.placeholder} ${candidate.hint ?? ""}`,
          ),
        );
        const groups = new Set(targets.map(group));
        return groups.size === 1 && groups.has(group(control));
      }),
    );
  return null;
}

/** An explicit answer on the retained application is the person's decision. */
export function isAnswerFromThisApplication(
  answer: CandidateReusableAnswer | null,
  application: { resultId?: string; applicationRecordId?: string },
  location: string | null,
): boolean {
  const scope = answer?.applicationScope;
  if (!scope) return false;
  if (scope.location && scope.location !== location) return false;
  return Boolean(
    (application.resultId && scope.resultId === application.resultId) ||
    (application.applicationRecordId &&
      scope.applicationRecordId === application.applicationRecordId),
  );
}
