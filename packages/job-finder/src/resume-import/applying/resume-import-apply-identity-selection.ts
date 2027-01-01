import type { ResumeImportFieldCandidate } from "@nestor/contracts";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { toStringArray } from "../workflow/resume-import-common";

export function selectIdentity(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
) {
  switch (key) {
    // Resume headers are often set in capitals; that is styling, not a
    // spelling, and it followed people onto every form and generated PDF.
    case "identity.firstName":
      if (typeof value === "string") {
        selection.scalarFields.firstName = normalizeShoutedName(value);
      }
      break;
    case "identity.lastName":
      if (typeof value === "string") {
        selection.scalarFields.lastName = normalizeShoutedName(value);
      }
      break;
    case "identity.middleName":
      selection.scalarFields.middleName =
        typeof value === "string" ? normalizeShoutedName(value) : null;
      break;
    case "identity.fullName":
      if (typeof value === "string") {
        selection.scalarFields.fullName = normalizeShoutedName(value);
      }
      break;
    case "identity.headline":
      if (typeof value === "string") {
        selection.scalarFields.headline = value;
      }
      break;
    case "identity.summary":
      if (typeof value === "string") {
        selection.scalarFields.summary = value;
      }
      break;
    case "identity.yearsExperience": {
      // Models regularly answer "8" or "8+" for a numeric field; dropping
      // the string silently left Years empty after an otherwise good read.
      const years =
        typeof value === "number"
          ? value
          : typeof value === "string"
            ? Number.parseFloat(value.replace(/[^0-9.]/g, ""))
            : Number.NaN;
      if (Number.isFinite(years) && years > 0) {
        selection.scalarFields.yearsExperience = years;
      }
      break;
    }
  }
}

export function selectAddress(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
  targetKey: string,
) {
  switch (key) {
    case "location.currentLocation":
      if (typeof value === "string") {
        selection.scalarFields.currentLocation = value;
      }
      break;
    case "location.currentCity":
    case "location.currentRegion":
    case "location.currentCountry":
      selection.scalarFields[
        targetKey as "currentCity" | "currentRegion" | "currentCountry"
      ] = typeof value === "string" ? value : null;
      break;
    case "location.timeZone":
    case "identity.timeZone":
      if (typeof value === "string" && value.trim()) {
        selection.scalarFields.timeZone = value.trim();
      }
      break;
    case "location.streetAddress":
    case "location.postalCode":
    case "identity.dateOfBirth":
      if (typeof value === "string" && value.trim())
        selection.scalarFields[
          targetKey as "streetAddress" | "postalCode" | "dateOfBirth"
        ] = value.trim();
      break;
    case "identity.citizenshipCountries": {
      const countries = uniqueStrings(toStringArray(value));
      if (countries.length > 0)
        selection.scalarFields.citizenshipCountries = countries;
      break;
    }
  }
}

export function selectContact(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
) {
  switch (key) {
    case "contact.email":
      if (typeof value === "string" && value.trim()) {
        selection.scalarFields.email = value.trim();
      }
      break;
    case "contact.secondaryEmail":
      if (typeof value === "string" && value.trim()) {
        selection.scalarFields.secondaryEmail = value.trim();
      }
      break;
    case "contact.phone":
      if (typeof value === "string" && value.trim()) {
        selection.scalarFields.phone = value.trim();
      }
      break;
    case "contact.backupPhone":
      if (typeof value === "string" && value.trim()) {
        selection.scalarFields.backupPhone = value.trim();
      }
      break;
    default:
      selectContactLinks(key, value, selection);
  }
}

export function selectApplicationIdentityAndNarrative(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
) {
  switch (key) {
    case "application_identity.preferredEmail":
      selection.scalarFields.applicationIdentity = {
        ...(selection.scalarFields.applicationIdentity ?? {}),
        preferredEmail: typeof value === "string" ? value : null,
      };
      break;
    case "application_identity.preferredPhone":
      selection.scalarFields.applicationIdentity = {
        ...(selection.scalarFields.applicationIdentity ?? {}),
        preferredPhone: typeof value === "string" ? value : null,
      };
      break;
    case "application_identity.preferredLinkUrls":
      selection.scalarFields.applicationIdentity = {
        ...(selection.scalarFields.applicationIdentity ?? {}),
        preferredLinkUrls: toStringArray(value),
      };
      break;
    case "narrative.professionalStory":
      selection.scalarFields.narrative = {
        ...(selection.scalarFields.narrative ?? {}),
        professionalStory: typeof value === "string" ? value : null,
      };
      break;
    case "narrative.nextChapterSummary":
      selection.scalarFields.narrative = {
        ...(selection.scalarFields.narrative ?? {}),
        nextChapterSummary: typeof value === "string" ? value : null,
      };
      break;
    case "narrative.careerTransitionSummary":
      selection.scalarFields.narrative = {
        ...(selection.scalarFields.narrative ?? {}),
        careerTransitionSummary: typeof value === "string" ? value : null,
      };
      break;
  }
}

/**
 * "DANA KIM" → "Dana Kim". Only words that are entirely upper case change;
 * "McKay", "de la Cruz" and initials like "J." stay as written.
 */
function normalizeShoutedName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word) =>
      word.length > 1 && word === word.toUpperCase() && /\p{L}/u.test(word)
        ? word
            .toLowerCase()
            .replace(
              /(^|[-'’])(\p{L})/gu,
              (_match: string, separator: string, letter: string) =>
                `${separator}${letter.toUpperCase()}`,
            )
        : word,
    )
    .join(" ");
}

function selectContactLinks(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
) {
  switch (key) {
    case "contact.portfolioUrl":
      selection.scalarFields.portfolioUrl =
        typeof value === "string" ? value : null;
      break;
    case "contact.linkedinUrl":
      selection.scalarFields.linkedinUrl =
        typeof value === "string" ? value : null;
      break;
    case "contact.githubUrl":
      selection.scalarFields.githubUrl =
        typeof value === "string" ? value : null;
      break;
    case "contact.personalWebsiteUrl":
      selection.scalarFields.personalWebsiteUrl =
        typeof value === "string" ? value : null;
      break;
  }
}
