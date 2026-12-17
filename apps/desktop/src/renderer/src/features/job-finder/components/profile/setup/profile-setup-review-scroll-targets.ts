import { profileRecordCardId } from "../profile-record-focus";
import {
  getReviewItemFormRecordId,
  type ProfileSetupReviewItem,
} from "./profile-setup-screen-helpers";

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
  if (item.target.domain === "identity") {
    switch (item.target.key) {
      case "summary":
        return "profile-setup-field-identity-professional-summary";
      case "fullName":
      case "firstName":
        return "profile-setup-field-identity-first-name";
      case "middleName":
        return "profile-setup-field-identity-middle-name";
      case "lastName":
        return "profile-setup-field-identity-last-name";
      case "headline":
        return "profile-setup-field-identity-headline";
      case "currentLocation":
      case "currentCity":
        return "profile-setup-field-identity-city";
      case "currentRegion":
        return "profile-setup-field-identity-region";
      case "currentCountry":
        return "profile-setup-field-identity-country";
      case "streetAddress":
        return "profile-setup-field-identity-street-address";
      case "postalCode":
        return "profile-setup-field-identity-postal-code";
      case "timeZone":
        return "profile-setup-field-identity-time-zone";
      case "dateOfBirth":
        return "profile-setup-field-identity-date-of-birth";
      case "citizenshipCountries":
        return "profile-setup-field-identity-citizenship";
      case "contactPath":
      case "email":
        return "profile-setup-field-identity-email";
      case "secondaryEmail":
        return "profile-setup-field-identity-secondary-email";
      case "phone":
        return "profile-setup-field-identity-phone";
      case "backupPhone":
        return "profile-setup-field-identity-backup-phone";
      case "portfolioUrl":
      case "personalWebsiteUrl":
        return "profile-setup-field-identity-website";
      case "githubUrl":
        return "profile-setup-field-identity-github-url";
      case "linkedinUrl":
        return "profile-setup-field-identity-linkedin-url";
      case "yearsExperience":
        return "profile-setup-field-identity-years-experience";
    }
  }

  if (item.target.domain === "narrative") {
    switch (item.target.key) {
      case "professionalStory":
        return "profile-setup-field-narrative-professional-story";
      case "nextChapterSummary":
        return "profile-setup-field-narrative-next-chapter";
      case "careerTransitionSummary":
        return "profile-setup-field-narrative-career-transition";
      case "differentiators":
        return "profile-setup-field-narrative-differentiators";
      case "motivationThemes":
        return "profile-setup-field-narrative-motivation-themes";
    }
  }

  if (item.target.domain === "answer_bank") {
    switch (item.target.key) {
      case "availability":
        return "profile-setup-field-answer-bank-availability";
      case "visaSponsorship":
        return "profile-setup-field-answer-bank-visa-sponsorship";
      case "relocation":
        return "profile-setup-field-answer-bank-relocation";
      case "selfIntroduction":
        return "profile-setup-field-answer-bank-self-introduction";
      case "careerTransition":
        return "profile-setup-field-answer-bank-career-transition";
    }
  }

  if (item.target.domain === "application_identity") {
    switch (item.target.key) {
      case "preferredEmail":
        return "profile-setup-field-application-identity-preferred-email";
      case "preferredPhone":
        return "profile-setup-field-application-identity-preferred-phone";
      case "preferredLinkUrls":
        return "profile-setup-field-application-identity-preferred-links";
    }
  }

  if (item.target.domain === "work_eligibility") {
    switch (item.target.key) {
      case "authorizedWorkCountries":
        return "profile-setup-field-eligibility-authorized-work-countries";
      case "requiresVisaSponsorship":
        return "profile-setup-field-eligibility-requires-visa-sponsorship";
      case "remoteEligible":
        return "profile-setup-field-eligibility-remote-eligible";
      case "willingToRelocate":
        return "profile-setup-field-eligibility-willing-to-relocate";
      case "willingToTravel":
        return "profile-setup-field-eligibility-willing-to-travel";
      case "availableStartDate":
        return "profile-setup-field-eligibility-available-start-date";
    }
  }

  if (item.target.domain === "search_preferences") {
    switch (item.target.key) {
      case "targetRoles":
        return "profile-setup-field-search-preferences-target-roles";
      case "locations":
        return "profile-setup-field-search-preferences-locations";
      case "workModes":
        return "profile-setup-field-search-preferences-work-modes";
      case "compensation":
        return "profile-setup-field-search-preferences-compensation";
      case "salaryCurrency":
        return "profile-setup-field-search-preferences-salary-currency";
    }
  }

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
