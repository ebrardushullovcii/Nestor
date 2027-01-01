import {
  inferAdministrativeAreaCountry,
  resolveCountryName,
} from "../../shared/location-normalization";

const KNOWN_COUNTRY_LIKE_LOCATION_PARTS = new Set([
  "kosovo",
  "albania",
  "germany",
  "france",
  "italy",
  "spain",
  "portugal",
  "netherlands",
  "belgium",
  "switzerland",
  "austria",
  "uk",
  "united kingdom",
  "england",
  "usa",
  "united states",
  "canada",
  "australia",
  "japan",
  "india",
  "singapore",
]);

const POSTAL_CODE_SUFFIX_PATTERN =
  /\s+(?:\d{5}(?:-\d{4})?|[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d|\d{4,6})$/;

/**
 * Removes a trailing postal code from an administrative-area token so an
 * imported line such as "Cedar Park, TX 78613" yields the region "TX" instead
 * of "TX 78613". The unsplit line stays available as the displayed location.
 */
function stripPostalCodeSuffix(part: string | null | undefined): string | null {
  if (!part) {
    return part ?? null;
  }

  const stripped = part.replace(POSTAL_CODE_SUFFIX_PATTERN, "").trim();
  return stripped.length > 0 ? stripped : part;
}

export function parseLocationParts(location: string | null | undefined): {
  currentCity: string | null;
  currentRegion: string | null;
  currentCountry: string | null;
} {
  if (!location) {
    return {
      currentCity: null,
      currentRegion: null,
      currentCountry: null,
    };
  }

  const parts = location
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return {
      currentCity: null,
      currentRegion: null,
      currentCountry: null,
    };
  }

  if (parts.length === 1) {
    return {
      currentCity: parts[0] ?? null,
      currentRegion: null,
      currentCountry: null,
    };
  }

  if (parts.length === 2) {
    const secondPart = parts[1] ?? "";
    const normalizedSecondPart = secondPart.toLowerCase();
    const region = stripPostalCodeSuffix(secondPart);
    const administrativeCountry = inferAdministrativeAreaCountry([region]);

    if (
      KNOWN_COUNTRY_LIKE_LOCATION_PARTS.has(normalizedSecondPart) ||
      (!administrativeCountry &&
        normalizedSecondPart !== "georgia" &&
        !/^[a-z]{2}$/i.test(normalizedSecondPart) &&
        resolveCountryName(secondPart) !== null)
    ) {
      return {
        currentCity: parts[0] ?? null,
        currentRegion: null,
        currentCountry: parts[1] ?? null,
      };
    }

    return {
      currentCity: parts[0] ?? null,
      currentRegion: region,
      currentCountry: administrativeCountry,
    };
  }

  return {
    currentCity: parts[0] ?? null,
    currentRegion: stripPostalCodeSuffix(parts[1]),
    currentCountry: parts[parts.length - 1] ?? null,
  };
}
