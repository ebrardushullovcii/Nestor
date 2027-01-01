import {
  formatProofBankForModel,
  normalizeProofEntityName,
} from "@nestor/contracts";
import { candidateZoneOffsets } from "../../shared-eligibility";
import { phoneCallingCode, phoneLocalNumber } from "../answers/phone-answer";
import { workEligibilityForModel } from "../../search/shared/person-eligibility";
import type { ApplyAnswerSources } from "../types";

/** Keep the owner record and its scalar catalog on the same confirmed rows. */
export function confirmedProfile(profile: ApplyAnswerSources["profile"]) {
  return {
    ...profile,
    experiences: profile.experiences.filter((entry) => !entry.isDraft),
    education: profile.education.filter((entry) => !entry.isDraft),
    certifications: profile.certifications.filter((entry) => !entry.isDraft),
    links: profile.links.filter((entry) => !entry.isDraft),
  };
}

/** True when a record holds at least one non-null, non-empty value. */
function hasPopulatedFields(
  value: Record<string, unknown> | undefined,
): boolean {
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
            typeof link.url === "string" && link.url.trim().length > 0,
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
