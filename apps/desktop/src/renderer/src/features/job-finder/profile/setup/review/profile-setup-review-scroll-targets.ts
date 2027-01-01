import { profileRecordCardId } from "../../background/records/profile-record-focus";
import {
  getReviewItemFormRecordId,
  type ProfileSetupReviewItem,
} from "../profile-setup-screen-helpers";

function getReviewItemInferenceText(item: ProfileSetupReviewItem): string {
  return [
    item.label,
    item.reason,
    item.proposedValue ?? "",
    item.sourceSnippet ?? "",
  ]
    .join(" ")
    .toLowerCase();
}

function inferExperienceField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/\bremote\b|\bhybrid\b|\bonsite\b|on-site|work mode/.test(text)) {
    return "work-mode";
  }

  if (/company url|company website|employer website|website/.test(text)) {
    return "company-url";
  }

  if (/employment type|full-time|part-time|contract|freelance/.test(text)) {
    return "employment-type";
  }

  if (/\blocation\b|city|region|country/.test(text)) {
    return "location";
  }

  if (/start date|started|from /.test(text)) {
    return "start-date";
  }

  if (/summary|overview|achievement|impact|bullet/.test(text)) {
    return "summary";
  }

  if (/end date|ended|until|\bpresent\b|\bcurrent role\b/.test(text)) {
    return "end-date";
  }

  if (/\bcompany\b|employer|organization|organisation/.test(text)) {
    return "company-name";
  }

  return "title";
}

function inferEducationField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/field of study|major|subject/.test(text)) {
    return "field-of-study";
  }

  if (/\blocation\b|campus|city|country/.test(text)) {
    return "location";
  }

  if (/start date|started|from /.test(text)) {
    return "start-date";
  }

  if (/end date|graduated|until|completed/.test(text)) {
    return "end-date";
  }

  if (/summary|highlight|highlights/.test(text)) {
    return "summary";
  }

  if (/degree|diploma|certificate/.test(text)) {
    return "degree";
  }

  return "school-name";
}

function inferCertificationField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/issuer|issued by/.test(text)) {
    return "issuer";
  }

  if (/issue date|issued on/.test(text)) {
    return "issue-date";
  }

  if (/expiry|expires|expiration/.test(text)) {
    return "expiry-date";
  }

  if (/credential url|url|link/.test(text)) {
    return "credential-url";
  }

  return "name";
}

function inferProjectField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/repository|repo/.test(text)) {
    return "repository-url";
  }

  if (/case study/.test(text)) {
    return "case-study-url";
  }

  if (/project url|website|demo|link|url/.test(text)) {
    return "project-url";
  }

  if (/project type|type/.test(text)) {
    return "project-type";
  }

  if (/role/.test(text)) {
    return "role";
  }

  if (/impact|outcome|result/.test(text)) {
    return "outcome";
  }

  if (/summary|overview/.test(text)) {
    return "summary";
  }

  return "name";
}

function inferLinkField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/\burl\b|https?:\/\//.test(text)) {
    return "url";
  }

  if (/kind|type|linkedin|github|portfolio|website/.test(text)) {
    return "kind";
  }

  return "label";
}

function inferLanguageField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/proficiency|fluency|level|c2|c1|b2|b1|a2|a1|native/.test(text)) {
    return "proficiency";
  }

  if (/interview/.test(text)) {
    return "interview-preference";
  }

  if (/note|context/.test(text)) {
    return "notes";
  }

  return "language";
}

function inferProofField(item: ProfileSetupReviewItem): string {
  const text = getReviewItemInferenceText(item);

  if (/hero metric|metric|percentage|%|reduced|increased|grew/.test(text)) {
    return "hero-metric";
  }

  if (/supporting context|context/.test(text)) {
    return "supporting-context";
  }

  if (/claim|achievement|proof/.test(text)) {
    return "claim";
  }

  return "title";
}

export function getReviewItemScrollTargetId(
  item: ProfileSetupReviewItem,
): string | null {
  const fieldIds = Object.hasOwn(
    PROFILE_SETUP_REVIEW_FIELD_IDS,
    item.target.domain,
  )
    ? PROFILE_SETUP_REVIEW_FIELD_IDS[item.target.domain]
    : undefined;
  if (fieldIds && Object.hasOwn(fieldIds, item.target.key))
    return fieldIds[item.target.key] ?? null;

  const cardId = getReviewItemRecordCardId(item);
  if (!cardId) {
    // Missing work history has an Add experience action instead of a role.
    return item.target.domain === "experience"
      ? "profile-setup-experience"
      : null;
  }
  switch (item.target.domain) {
    case "experience":
      return `${cardId}-${inferExperienceField(item)}`;
    case "education":
      return `${cardId}-${inferEducationField(item)}`;
    case "certification":
      return `${cardId}-${inferCertificationField(item)}`;
    case "project":
      return `${cardId}-${inferProjectField(item)}`;
    case "link":
      return `${cardId}-${inferLinkField(item)}`;
    case "language":
      return `${cardId}-${inferLanguageField(item)}`;
    case "proof_point":
      return `${cardId}-${inferProofField(item)}`;
    default:
      return null;
  }
}

export function getReviewItemRecordCardId(item: ProfileSetupReviewItem) {
  return profileRecordCardId(
    item.target.domain,
    getReviewItemFormRecordId(item),
  );
}

const PROFILE_SETUP_REVIEW_FIELD_IDS: Partial<
  Record<
    ProfileSetupReviewItem["target"]["domain"],
    Readonly<Partial<Record<string, string>>>
  >
> = {
  identity: {
    summary: "profile-setup-field-identity-professional-summary",
    fullName: "profile-setup-field-identity-first-name",
    firstName: "profile-setup-field-identity-first-name",
    middleName: "profile-setup-field-identity-middle-name",
    lastName: "profile-setup-field-identity-last-name",
    headline: "profile-setup-field-identity-headline",
    currentLocation: "profile-setup-field-identity-city",
    currentCity: "profile-setup-field-identity-city",
    currentRegion: "profile-setup-field-identity-region",
    currentCountry: "profile-setup-field-identity-country",
    streetAddress: "profile-setup-field-identity-street-address",
    postalCode: "profile-setup-field-identity-postal-code",
    timeZone: "profile-setup-field-identity-time-zone",
    dateOfBirth: "profile-setup-field-identity-date-of-birth",
    citizenshipCountries: "profile-setup-field-identity-citizenship",
    contactPath: "profile-setup-field-identity-email",
    email: "profile-setup-field-identity-email",
    secondaryEmail: "profile-setup-field-identity-secondary-email",
    phone: "profile-setup-field-identity-phone",
    backupPhone: "profile-setup-field-identity-backup-phone",
    portfolioUrl: "profile-setup-field-identity-website",
    personalWebsiteUrl: "profile-setup-field-identity-website",
    githubUrl: "profile-setup-field-identity-github-url",
    linkedinUrl: "profile-setup-field-identity-linkedin-url",
    yearsExperience: "profile-setup-field-identity-years-experience",
  },
  narrative: {
    professionalStory: "profile-setup-field-narrative-professional-story",
    nextChapterSummary: "profile-setup-field-narrative-next-chapter",
    careerTransitionSummary: "profile-setup-field-narrative-career-transition",
    differentiators: "profile-setup-field-narrative-differentiators",
    motivationThemes: "profile-setup-field-narrative-motivation-themes",
  },
  answer_bank: {
    availability: "profile-setup-field-answer-bank-availability",
    visaSponsorship: "profile-setup-field-answer-bank-visa-sponsorship",
    relocation: "profile-setup-field-answer-bank-relocation",
    selfIntroduction: "profile-setup-field-answer-bank-self-introduction",
    careerTransition: "profile-setup-field-answer-bank-career-transition",
  },
  application_identity: {
    preferredEmail: "profile-setup-field-application-identity-preferred-email",
    preferredPhone: "profile-setup-field-application-identity-preferred-phone",
    preferredLinkUrls:
      "profile-setup-field-application-identity-preferred-links",
  },
  work_eligibility: {
    authorizedWorkCountries:
      "profile-setup-field-eligibility-authorized-work-countries",
    requiresVisaSponsorship:
      "profile-setup-field-eligibility-requires-visa-sponsorship",
    remoteEligible: "profile-setup-field-eligibility-remote-eligible",
    willingToRelocate: "profile-setup-field-eligibility-willing-to-relocate",
    willingToTravel: "profile-setup-field-eligibility-willing-to-travel",
    availableStartDate: "profile-setup-field-eligibility-available-start-date",
  },
  search_preferences: {
    targetRoles: "profile-setup-field-search-preferences-target-roles",
    locations: "profile-setup-field-search-preferences-locations",
    workModes: "profile-setup-field-search-preferences-work-modes",
    compensation: "profile-setup-field-search-preferences-compensation",
    salaryCurrency: "profile-setup-field-search-preferences-salary-currency",
  },
};
