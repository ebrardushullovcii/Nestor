import type { EmployerPageLocationEvidence, FoundJob } from "@nestor/contracts";
import {
  descriptionsMateriallyEqual,
  locationsMateriallyEqual,
  normalizeCompactFieldForCompare,
  normalizeListingWhitespace,
  normalizeSyncedEmployerLocation,
  sameListingCardText,
} from "../../postings/listing-text-normalize";

export type SavedListingRecord = {
  title: string;
  company: string;
  location: string;
  work_modes: number;
  salary_text: string | null;
  apply_url: string | null;
  posted_at: number;
  url: string;
  source_label: string;
  description: string;
  summary: string | null;
  seniority: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  facts_json: string;
};

export function compareCardEvidence(input: {
  job: FoundJob;
  preserveOwnFacts: boolean;
  existingFacts: Record<string, unknown>;
  repeatFullReadCoreUnchanged: boolean;
  fullRead: 0 | 1;
  employerLocation:
    | {
        pageUrl: string;
        quote: string;
        eligibilityNote?: string | undefined;
        location?: string | undefined;
      }
    | undefined;
}) {
  const {
    job,
    preserveOwnFacts,
    existingFacts,
    repeatFullReadCoreUnchanged,
    fullRead,
    employerLocation,
  } = input;
  const cardText = job.facts?.listingCardText;
  const cardChanged =
    !preserveOwnFacts &&
    cardText !== undefined &&
    cardText !== existingFacts.listingCardText &&
    !sameListingCardText(
      typeof existingFacts.listingCardText === "string"
        ? existingFacts.listingCardText
        : "",
      cardText,
      repeatFullReadCoreUnchanged,
    );
  // A complete card snapshot includes an explicit empty string when
  // nothing remains. A partial read or a body-only refresh is a patch.
  const cardSnapshot = Boolean(fullRead && cardText !== undefined);
  const listingLocation =
    job.facts?.listingLocation ||
    (cardSnapshot && employerLocation ? job.location : undefined);
  const locationChanged =
    !preserveOwnFacts &&
    (cardSnapshot || listingLocation !== undefined) &&
    listingLocation !== existingFacts.listingLocation &&
    !(
      typeof existingFacts.listingLocation === "string" &&
      listingLocation &&
      locationsMateriallyEqual(existingFacts.listingLocation, listingLocation)
    );

  return { cardText, cardChanged, listingLocation, locationChanged };
}

export function ownListingDisplay(input: {
  job: FoundJob;
  existingFacts: Record<string, unknown>;
  fullRead: 0 | 1;
  otherBoard: boolean;
  existingFullRead: number;
  existingRecord: SavedListingRecord | undefined;
  sameCanonicalApplyUrl: boolean;
}) {
  const {
    job,
    existingFacts,
    fullRead,
    otherBoard,
    existingFullRead,
    existingRecord,
    sameCanonicalApplyUrl,
  } = input;
  // The display can carry the employer's own label. A board read updates
  // its separate evidence without replacing that label.
  const employerLocation =
    job.facts?.employerPageLocation ??
    (existingFacts.employerPageLocation as
      | EmployerPageLocationEvidence
      | undefined);
  const displayLocation = employerLocation
    ? (normalizeSyncedEmployerLocation(employerLocation) ??
      (job.facts?.listingLocation || job.location))
    : job.location;
  const repeatFullReadCoreUnchanged =
    Boolean(fullRead && !otherBoard && existingFullRead === 1) &&
    existingRecord !== undefined &&
    normalizeListingWhitespace(job.title) ===
      normalizeListingWhitespace(existingRecord.title) &&
    normalizeListingWhitespace(job.company) ===
      normalizeListingWhitespace(existingRecord.company) &&
    (existingRecord.location === displayLocation ||
      locationsMateriallyEqual(existingRecord.location, displayLocation)) &&
    sameCanonicalApplyUrl &&
    descriptionsMateriallyEqual(existingRecord.description, job.description);

  // Another board's sighting must not overwrite or backfill an already-complete
  // saved listing's own fields (and spuriously fire fit triggers).

  return { employerLocation, displayLocation, repeatFullReadCoreUnchanged };
}

export function chooseOwnListingFields(input: {
  repeatFullReadCoreUnchanged: boolean;
  existingRecord: SavedListingRecord | undefined;
  job: FoundJob;
  displayLocation: string;
  effectiveWorkModes: number;
  locationEvidenceChanged: boolean;
  workModes: number;
  effectiveSalaryText: string | null;
  effectiveApplyUrl: string | null;
  applyUrl: string | null;
}) {
  const {
    repeatFullReadCoreUnchanged,
    existingRecord,
    job,
    displayLocation,
    workModes,
    applyUrl,
  } = input;
  let {
    effectiveWorkModes,
    locationEvidenceChanged,
    effectiveSalaryText,
    effectiveApplyUrl,
  } = input;
  const nextTitle =
    repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.title
      : job.title;
  const nextCompany =
    repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.company
      : job.company;
  const nextLocation =
    repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.location
      : displayLocation;
  // An exact card read owns the current modes, including a withdrawn
  // last mode. Unbound legacy refreshes can omit this field's evidence.
  effectiveWorkModes =
    repeatFullReadCoreUnchanged &&
    existingRecord &&
    !job.listingCardEvidence &&
    !locationEvidenceChanged &&
    !workModes
      ? existingRecord.work_modes
      : workModes;
  locationEvidenceChanged ||=
    nextLocation !== existingRecord?.location ||
    effectiveWorkModes !== existingRecord?.work_modes;
  effectiveSalaryText =
    repeatFullReadCoreUnchanged && existingRecord
      ? job.salaryText !== null &&
        normalizeCompactFieldForCompare(job.salaryText) !==
          normalizeCompactFieldForCompare(existingRecord.salary_text ?? "")
        ? job.salaryText
        : existingRecord.salary_text
      : job.salaryText;
  effectiveApplyUrl =
    repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.apply_url
      : applyUrl;

  return {
    nextTitle,
    nextCompany,
    nextLocation,
    effectiveWorkModes,
    locationEvidenceChanged,
    effectiveSalaryText,
    effectiveApplyUrl,
  };
}
