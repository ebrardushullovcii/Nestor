import { object, string } from "./feed-values";

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

export function formatCountryCode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "";
  if (/^[a-z]{2}$/iu.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    const expanded = regionNames.of(upper);
    return expanded && expanded !== upper ? `${expanded} (${upper})` : upper;
  }
  return trimmed;
}

function formatPostalAddress(value: unknown): string {
  const addr = object(value);
  const postal =
    addr.postalAddress && typeof addr.postalAddress === "object"
      ? object(addr.postalAddress)
      : addr;
  return [
    string(postal.addressLocality),
    string(postal.addressRegion),
    formatCountryCode(string(postal.addressCountry)),
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

export function extractPostingLocations(job: Record<string, unknown>): {
  jobLocations: string[];
  locationDetails: string[];
  locationHint: string;
  offices: Array<{ name: string; location: string }>;
} {
  const categories = object(job.categories);
  const location = object(job.location);
  const primaryLocation =
    string(location.name) ||
    string(job.location) ||
    string(categories.location);
  const primaryAddress = formatPostalAddress(job.address);

  const offices: Array<{ name: string; location: string }> = [];
  const officeLabels: string[] = [];
  if (Array.isArray(job.offices)) {
    for (const entry of job.offices) {
      const office = object(entry);
      const name = string(office.name).trim();
      const loc = string(office.location).trim();
      if (name || loc) offices.push({ name, location: loc });
      if (name && loc && !loc.toLowerCase().includes(name.toLowerCase())) {
        officeLabels.push(`${name} (${loc})`);
      } else if (loc || name) {
        officeLabels.push(loc || name);
      }
    }
  }

  const secondaryLabels: string[] = [];
  const secondaryLocations: string[] = [];
  if (Array.isArray(job.secondaryLocations)) {
    for (const entry of job.secondaryLocations) {
      const row = object(entry);
      const label = string(row.location).trim();
      if (label) secondaryLocations.push(label);
      const postal = formatPostalAddress(row.address);
      if (
        label &&
        postal &&
        !label.toLowerCase().includes(postal.toLowerCase())
      ) {
        secondaryLabels.push(`${label} (${postal})`);
      } else if (label || postal) {
        secondaryLabels.push(label || postal);
      }
    }
  }

  const allCategoryLocations = Array.isArray(categories.allLocations)
    ? categories.allLocations.map(string)
    : [];

  const countryLabel = formatCountryCode(string(job.country));
  const combined = [
    primaryLocation,
    ...(primaryAddress &&
    (!primaryLocation ||
      !primaryLocation.toLowerCase().includes(primaryAddress.toLowerCase()))
      ? [primaryAddress]
      : []),
    ...allCategoryLocations,
    ...secondaryLabels,
    ...officeLabels,
  ]
    .map((place) => place.trim())
    .filter(Boolean);

  if (
    countryLabel &&
    !combined.some((place) =>
      place
        .toLowerCase()
        .includes((countryLabel.split(" (")[0] ?? countryLabel).toLowerCase()),
    )
  ) {
    combined.push(countryLabel);
  }

  const locationDetails = [...new Set(combined)];
  return {
    jobLocations: [
      ...new Set(
        [primaryLocation, ...allCategoryLocations, ...secondaryLocations]
          .map((place) => place.trim())
          .filter(Boolean),
      ),
    ],
    locationDetails,
    locationHint: locationDetails.join(" / "),
    offices,
  };
}
