import type { CandidateProfile } from "@nestor/contracts";
import { hasProfileSetupPlaceholderValue } from "@nestor/contracts";
import type { ProfileEditorValues } from "../../profile/editing/profile-editor";
import { buildProfilePayload } from "../../profile/editing/profile-editor";

/**
 * Guided setup keeps its essentials intentionally compact: location and the
 * short summary are each edited through one field. Profile Basics exposes the
 * same facts through the newer structured fields, so normalize the compact
 * setup draft before it crosses the save boundary. This keeps the canonical
 * snapshot useful to every profile surface without changing the meaning of a
 * direct Profile edit.
 */
function normalizedSetupIdentity(
  profile: CandidateProfile,
  values: ProfileEditorValues,
): ProfileEditorValues["identity"] {
  const setupLocation = values.identity.currentLocation.trim();
  const persistedLocation = profile.currentLocation?.trim() ?? "";
  // The compact line is no longer an input: it is seeded from the stored
  // profile and can only be written by applying an imported location
  // suggestion, which itself only fires while the profile records no location
  // of its own. Once a location is stored, city, region and country are the
  // editors, and the line left behind on a still-mounted form must not rewrite
  // them — a later step's save turned a saved "Chicago / Illinois / United
  // States" into City "Remote - United States" with the other two emptied.
  const storesOwnLocation =
    persistedLocation.length > 0 &&
    !hasProfileSetupPlaceholderValue(
      "currentLocation",
      profile.currentLocation,
    );
  const structuredLocationChanged =
    values.identity.currentCity.trim() !==
      (profile.currentCity?.trim() ?? "") ||
    values.identity.currentRegion.trim() !==
      (profile.currentRegion?.trim() ?? "") ||
    values.identity.currentCountry.trim() !==
      (profile.currentCountry?.trim() ?? "");
  const locationChanged =
    !storesOwnLocation &&
    !structuredLocationChanged &&
    setupLocation !== persistedLocation;
  const locationParts = setupLocation
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    ...values.identity,
    ...(locationChanged
      ? {
          // Assign all three parts so a shorter edit clears the older parts.
          currentCity: locationParts[0] ?? "",
          currentRegion: locationParts[1] ?? "",
          currentCountry:
            locationParts.length > 2 ? (locationParts.at(-1) ?? "") : "",
        }
      : {}),
  };
}

function normalizedSetupSummary(
  profile: CandidateProfile,
  values: ProfileEditorValues,
): ProfileEditorValues["summary"] {
  const summary = values.identity.summary.trim();
  const persistedSummary = profile.summary?.trim() ?? "";
  // The shared Basics editor writes both summary fields. Only the older
  // compact editor wrote the plain summary alone. Editing the long summary
  // must never replace a separate short introduction.
  const summaryChanged =
    summary !== persistedSummary &&
    values.summary.fullSummary ===
      (profile.professionalSummary.fullSummary ?? "");

  return {
    ...values.summary,
    // An explicit setup edit (including clearing it) is authoritative.
    shortValueProposition: summaryChanged
      ? summary
      : values.summary.shortValueProposition,
  };
}

export function buildProfileSetupPayload(
  profile: CandidateProfile,
  values: ProfileEditorValues,
) {
  const profileResult = buildProfilePayload(profile, {
    ...values,
    identity: normalizedSetupIdentity(profile, values),
    summary: normalizedSetupSummary(profile, values),
  });

  if (!profileResult.payload) {
    return profileResult;
  }

  // Preserve the stored display line only while the person left every field
  // it is built from alone. Guided setup now edits city, region and country
  // directly, and testing the retired compact field on its own made that test
  // always true: a typed "Austin, TX" was composed correctly and then
  // overwritten with the old stored line, so "Save and continue" reported a
  // save and showed the previous value back.
  const locationPartUnchanged = (
    draft: string,
    stored: string | null | undefined,
  ) => draft.trim() === (stored?.trim() ?? "");
  const locationUnchanged =
    locationPartUnchanged(
      values.identity.currentLocation,
      profile.currentLocation,
    ) &&
    locationPartUnchanged(values.identity.currentCity, profile.currentCity) &&
    locationPartUnchanged(
      values.identity.currentRegion,
      profile.currentRegion,
    ) &&
    locationPartUnchanged(
      values.identity.currentCountry,
      profile.currentCountry,
    );
  if (!locationUnchanged) {
    return profileResult;
  }

  return {
    ...profileResult,
    payload: {
      ...profileResult.payload,
      currentLocation: profile.currentLocation,
    },
  };
}
