import { decodeHtmlEntities } from "./html-entities";
import { collapseWhitespace } from "./html-to-text";

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = collapseWhitespace(decodeHtmlEntities(value));
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (isRecord(value)) {
    return readString(value.name ?? value["@value"] ?? value.text ?? null);
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const read = readString(entry);
      if (read) {
        return read;
      }
    }
  }
  return null;
}

export function readOrganizationName(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const name = readOrganizationName(entry);
      if (name) {
        return name;
      }
    }
    return null;
  }
  if (isRecord(value)) {
    return readString(value.name ?? value.legalName ?? null);
  }
  return readString(value);
}

// The display label can collapse different claims into "Remote (Argentina)".
// Keep the publisher's field names, values and arrays alongside that summary.
export function publishedWorkFacts(node: JsonRecord): JsonRecord {
  const facts: JsonRecord = {};
  for (const key of [
    "jobLocation",
    "applicantLocationRequirements",
    "jobLocationType",
    "remote",
    "isRemote",
    "workplaceType",
    "workHours",
    "timeZone",
    "travelRequirements",
  ]) {
    if (node[key] != null) facts[key] = node[key];
  }
  return facts;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function locationCountry(value: unknown): string | null {
  const country = readString(value);
  return country && /^[a-z]{2}$/iu.test(country)
    ? (regionNames.of(country.toUpperCase()) ?? country)
    : country;
}

export function readLocation(node: JsonRecord): {
  location: string | null;
  workModeHints: string[];
} {
  const hints: string[] = [];
  const locationType = readString(node.jobLocationType);
  if (locationType && /telecommute|remote/iu.test(locationType)) {
    hints.push("remote");
  }

  const places: string[] = [];
  const jobLocation = node.jobLocation;
  const entries = Array.isArray(jobLocation) ? jobLocation : [jobLocation];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      const plain = readString(entry);
      if (plain) {
        places.push(plain);
      }
      continue;
    }
    const address = isRecord(entry.address) ? entry.address : entry;
    const parts = [
      readString(address.addressLocality),
      readString(address.addressRegion),
      locationCountry(address.addressCountry),
    ].filter((part): part is string => Boolean(part));
    const label = parts.length > 0 ? parts.join(", ") : readString(entry.name);
    if (label) {
      places.push(label);
    }
  }

  // "Austin, Texas, United States" already says "United States": a broader
  // place that is contained in a more specific one adds nothing.
  const unique = [...new Set(places)].filter(
    (place, _index, all) =>
      !all.some(
        (other) =>
          other !== place && other.toLowerCase().includes(place.toLowerCase()),
      ),
  );
  // Office addresses and applicant restrictions are independent facts.
  const requirement = node.applicantLocationRequirements;
  const regions = (Array.isArray(requirement) ? requirement : [requirement])
    .map((entry) => readString(entry))
    .filter((entry): entry is string => Boolean(entry));
  if (!unique.length && hints.includes("remote")) {
    unique.push(regions.length ? `Remote (${regions.join(", ")})` : "Remote");
  } else if (regions.length) {
    unique.push(`Applicant location requirements: ${regions.join(", ")}`);
  }
  return {
    location: unique.length > 0 ? unique.join(" · ") : null,
    workModeHints: hints,
  };
}

// toLocaleString builds a formatter on every call in Electron's main process;
// a 900-site search spent about 270 ms of main's time on salary amounts.
const wholeAmount = new Intl.NumberFormat("en-US");

const fractionalAmount = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

function formatAmount(value: number): string {
  return (Number.isInteger(value) ? wholeAmount : fractionalAmount).format(
    value,
  );
}

export function readSalary(node: JsonRecord): string | null {
  const salary = node.baseSalary ?? node.estimatedSalary;
  const entry: unknown = Array.isArray(salary)
    ? (salary as unknown[])[0]
    : salary;
  if (!isRecord(entry)) {
    return readString(entry);
  }
  const currency = readString(entry.currency) ?? "";
  const value = isRecord(entry.value) ? entry.value : entry;
  const toNumber = (candidate: unknown): number | null => {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === "string") {
      const parsed = Number(candidate.replace(/[^0-9.]/gu, ""));
      return Number.isFinite(parsed) && candidate.trim() !== "" ? parsed : null;
    }
    return null;
  };
  const min = toNumber(value.minValue);
  const max = toNumber(value.maxValue);
  const single = toNumber(value.value);
  const unit = readString(value.unitText);
  const unitLabel = unit
    ? ({ HOUR: "hour", DAY: "day", WEEK: "week", MONTH: "month", YEAR: "year" }[
        unit.toUpperCase()
      ] ?? unit.toLowerCase())
    : null;

  let range: string | null = null;
  if (min !== null && max !== null && max !== min) {
    range = `${formatAmount(min)} – ${formatAmount(max)}`;
  } else if (min !== null || max !== null || single !== null) {
    range = formatAmount((single ?? min ?? max) as number);
  }
  if (!range) {
    return null;
  }
  return `${currency ? `${currency} ` : ""}${range}${unitLabel ? ` / ${unitLabel}` : ""}`;
}

export function readIsoDate(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) {
    return null;
  }
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function readEmploymentType(value: unknown): string | null {
  const raw = Array.isArray(value)
    ? value
        .map((entry) => readString(entry))
        .filter(Boolean)
        .join(", ")
    : readString(value);
  if (!raw) {
    return null;
  }
  return raw
    .split(/\s*,\s*/u)
    .map((part) =>
      part
        .toLowerCase()
        .replace(/_/gu, "-")
        .replace(/\b([a-z])/gu, (match) => match.toUpperCase()),
    )
    .join(", ");
}

export function readDirectApplyUrl(node: JsonRecord): string | null {
  const url = readString(node.url) ?? null;
  const directApply = node.directApply;
  return directApply === true && url ? url : null;
}
