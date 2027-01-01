import {
  type CandidateProfile,
  isFreshStartCandidateProfile,
} from "@nestor/contracts";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import { deriveResumeNameParts } from "../resume-identity";
import { parseLocationParts, mergeLinkRecords } from "../profile-merge";
import {
  normalizeText,
  uniqueStrings,
} from "../../shared/job-finder-text-and-ids";
import { selfLimitSlice } from "@nestor/core";

export function preparePersonalDetails(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
) {
  const composedImportedLocation = [
    selection.scalarFields.currentCity,
    selection.scalarFields.currentRegion,
    selection.scalarFields.currentCountry,
  ]
    .filter((part): part is string => Boolean(part && part.trim().length > 0))
    .join(", ");
  const currentLocation =
    selection.scalarFields.currentLocation ??
    (composedImportedLocation || profile.currentLocation);
  const fullName = selection.scalarFields.fullName ?? profile.fullName;
  const name = deriveResumeNameParts(fullName, selection.scalarFields);
  // An unrelated later stage must not parse the old display line again.
  // A blank region can be the correct value, as in "Rotterdam, NL".
  const locationParts = parseLocationParts(
    selection.scalarFields.currentLocation,
  );
  const derivedCurrentRegion =
    selection.scalarFields.currentCountry &&
    locationParts.currentRegion &&
    normalizeText(locationParts.currentRegion) ===
      normalizeText(selection.scalarFields.currentCountry)
      ? null
      : locationParts.currentRegion;
  return {
    currentLocation,
    fullName,
    name,
    locationParts,
    derivedCurrentRegion,
  };
}

export function importedPersonalFields(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
  {
    currentLocation,
    fullName,
    name,
    locationParts,
    derivedCurrentRegion,
  }: ReturnType<typeof preparePersonalDetails>,
) {
  return {
    firstName: selection.scalarFields.fullName
      ? name.firstName
      : (selection.scalarFields.firstName ?? profile.firstName),
    lastName: selection.scalarFields.fullName
      ? name.lastName
      : (selection.scalarFields.lastName ?? profile.lastName),
    middleName:
      selection.scalarFields.middleName !== undefined
        ? selection.scalarFields.middleName
        : selection.scalarFields.fullName
          ? name.middleName
          : profile.middleName,
    fullName,
    headline: selection.scalarFields.headline ?? profile.headline,
    summary: selection.scalarFields.summary ?? profile.summary,
    ...importedLocationFields(profile, selection, {
      currentLocation,
      locationParts,
      derivedCurrentRegion,
    }),
    // A differing saved value reaches here only once the person chose it.
    streetAddress:
      selection.scalarFields.streetAddress ?? profile.streetAddress,
    postalCode: selection.scalarFields.postalCode ?? profile.postalCode,
    dateOfBirth: selection.scalarFields.dateOfBirth ?? profile.dateOfBirth,
    citizenshipCountries:
      selection.scalarFields.citizenshipCountries ??
      profile.citizenshipCountries,
    yearsExperience:
      selection.scalarFields.yearsExperience ??
      (isFreshStartCandidateProfile(profile) && profile.yearsExperience === 0
        ? null
        : profile.yearsExperience),
  };
}

export function prepareContactLinks(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
) {
  const namedLinks = [
    ["Website", "website", selection.scalarFields.personalWebsiteUrl],
    ["Portfolio", "portfolio", selection.scalarFields.portfolioUrl],
  ] as const;
  const importedLinks = [...selection.links];
  for (const [label, kind, url] of namedLinks) {
    if (
      url &&
      ![...profile.links, ...importedLinks].some((link) => link.url === url)
    ) {
      importedLinks.push({
        id: `import_${kind}`,
        label,
        kind,
        url,
        isDraft: false,
      });
    }
  }
  const mergedLinks = mergeLinkRecords(profile.links, importedLinks);
  const preferredLinkUrls = uniqueStrings(
    selection.scalarFields.applicationIdentity?.preferredLinkUrls ?? [],
  );
  const nextLinkedinUrl =
    selection.scalarFields.linkedinUrl ?? profile.linkedinUrl;
  const rawPersonalWebsiteUrl =
    selection.scalarFields.personalWebsiteUrl ?? profile.personalWebsiteUrl;
  const nextPersonalWebsiteUrl =
    selection.scalarFields.personalWebsiteUrl &&
    nextLinkedinUrl &&
    rawPersonalWebsiteUrl &&
    nextLinkedinUrl === rawPersonalWebsiteUrl
      ? profile.personalWebsiteUrl
      : rawPersonalWebsiteUrl;
  const preferredLinkIds =
    preferredLinkUrls.length > 0
      ? mergedLinks
          .filter((entry) => entry.url && preferredLinkUrls.includes(entry.url))
          .map((entry) => entry.id)
      : profile.applicationIdentity.preferredLinkIds.length > 0
        ? profile.applicationIdentity.preferredLinkIds
        : selfLimitSlice(
            mergedLinks.filter((entry) => entry.kind && entry.kind !== "other"),
            0,
            3,
            "packages/job-finder/src/resume-import/applying/resume-import-apply-personal-details.ts",
          ).map((entry) => entry.id);

  return {
    mergedLinks,
    nextLinkedinUrl,
    nextPersonalWebsiteUrl,
    preferredLinkIds,
  };
}

export function resolvePreferredContact(input: {
  existingPreferred: string | null;
  existingPrimary: string | null;
  importedPreferred: string | null | undefined;
  importedPrimary: string | null | undefined;
  kind: "email" | "phone";
}): string | null {
  if (input.importedPreferred != null) {
    return input.importedPreferred;
  }

  if (input.importedPrimary != null) {
    const normalizeContact = (value: string | null): string =>
      input.kind === "phone"
        ? (value ?? "").replace(/\D/gu, "")
        : normalizeText(value ?? "");
    const normalizedPreferred = normalizeContact(input.existingPreferred);
    const normalizedPrimary = normalizeContact(input.existingPrimary);

    if (!normalizedPreferred || normalizedPreferred === normalizedPrimary) {
      return input.importedPrimary;
    }
  }

  return input.existingPreferred ?? input.existingPrimary;
}

function importedLocationFields(
  profile: CandidateProfile,
  selection: ResolvedResumeImportSelection,
  {
    currentLocation,
    locationParts,
    derivedCurrentRegion,
  }: Pick<
    ReturnType<typeof preparePersonalDetails>,
    "currentLocation" | "locationParts" | "derivedCurrentRegion"
  >,
) {
  return {
    currentLocation,
    currentCity:
      selection.scalarFields.currentCity !== undefined
        ? selection.scalarFields.currentCity
        : (locationParts.currentCity ?? profile.currentCity),
    currentRegion:
      selection.scalarFields.currentRegion !== undefined
        ? selection.scalarFields.currentRegion
        : (derivedCurrentRegion ?? profile.currentRegion),
    currentCountry:
      selection.scalarFields.currentCountry !== undefined
        ? selection.scalarFields.currentCountry
        : (locationParts.currentCountry ?? profile.currentCountry),
    timeZone:
      selection.scalarFields.timeZone !== undefined
        ? selection.scalarFields.timeZone
        : profile.timeZone,
  };
}
