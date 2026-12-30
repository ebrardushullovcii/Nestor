import {
  type JobPosting,
  type SavedJob,
  type SavedJobDiscoveryProvenance,
} from "@nestor/contracts";
import { parseNormalizedCompensation } from "./matching-compensation";
import { prepareDiscoveryPosting } from "./discovery-posting-preparation";
import {
  canSwitchCanonicalSighting,
  selectCanonicalSighting,
} from "./listing-sightings";
import { detectAtsProvider } from "./posting-ats-provider";

const SIGHTING_ROUTE_FIELDS = [
  "canonicalUrl",
  "applicationUrl",
  "applyPath",
  "easyApplyEligible",
  "source",
  "sourceJobId",
  "discoveryMethod",
  "collectionMethod",
  "providerKey",
  "providerBoardToken",
  "providerIdentifier",
  "atsProvider",
] as const satisfies readonly (keyof JobPosting)[];

function copySightingRouteFields<T extends JobPosting>(
  target: T,
  from: JobPosting,
): T {
  const next = { ...target } as Record<string, unknown>;
  for (const field of SIGHTING_ROUTE_FIELDS) {
    next[field] = from[field];
  }
  return next as T;
}

/**
 * Point a job at one of its own sightings: listing, application link, apply
 * path and identity fields all come from that sighting, never half from
 * another. Its stored display facts move with the route.
 */
function applySightingRoute<T extends JobPosting>(
  job: T,
  sighting: SavedJobDiscoveryProvenance,
): T {
  if (
    !sighting.listingUrl ||
    (!sighting.listingFacts && sighting.listingUrl !== job.canonicalUrl)
  )
    return job;
  const applyPath = sighting.applyPath ?? job.applyPath;
  const sameProvider =
    (sighting.providerKey ?? null) === (job.providerKey ?? null);
  const routed = {
    ...job,
    ...(sighting.listingFacts ?? {}),
    ...(sighting.listingFacts
      ? {
          normalizedCompensation: parseNormalizedCompensation(
            sighting.listingFacts.salaryText,
          ),
        }
      : {}),
    canonicalUrl: sighting.listingUrl,
    applicationUrl: sighting.routeReadAt
      ? (sighting.pageApplyUrl ?? null)
      : (sighting.applicationUrl ?? null),
    applyPath,
    easyApplyEligible: applyPath === "easy_apply",
    sourceJobId: sighting.sourceJobId ?? job.sourceJobId,
    collectionMethod: sighting.collectionMethod,
    providerKey: sighting.providerKey ?? null,
    providerBoardToken: sighting.providerBoardToken ?? null,
    providerIdentifier: sameProvider ? job.providerIdentifier : null,
  } as T;
  return prepareDiscoveryPosting({
    ...routed,
    atsProvider: detectAtsProvider(routed),
  } as T);
}

export function settleCanonicalRoute(
  enrichedPosting: JobPosting,
  existingJob: SavedJob,
  provenance: readonly SavedJobDiscoveryProvenance[],
  posting: JobPosting,
): JobPosting {
  // Work has started on this job: its listing and link stay where they are.
  if (!canSwitchCanonicalSighting(existingJob)) {
    return copySightingRouteFields(
      {
        ...enrichedPosting,
        title: existingJob.title,
        company: existingJob.company,
        location: existingJob.location,
        description: existingJob.description,
        summary: existingJob.summary,
        salaryText: existingJob.salaryText,
        normalizedCompensation: existingJob.normalizedCompensation,
        seniority: existingJob.seniority,
      },
      existingJob,
    );
  }
  const winner = selectCanonicalSighting(provenance);
  if (!winner || winner.listingUrl === existingJob.canonicalUrl) {
    if (posting.canonicalUrl === existingJob.canonicalUrl)
      return winner?.routeReadAt
        ? applySightingRoute(enrichedPosting, winner)
        : enrichedPosting;
    return copySightingRouteFields(
      {
        ...enrichedPosting,
        title: existingJob.title,
        company: existingJob.company,
        location: existingJob.location,
        description: existingJob.description,
        summary: existingJob.summary,
        salaryText: existingJob.salaryText,
        normalizedCompensation: existingJob.normalizedCompensation,
        seniority: existingJob.seniority,
      },
      existingJob,
    );
  }
  if (winner.listingUrl === enrichedPosting.canonicalUrl) {
    return {
      ...enrichedPosting,
      title: posting.title,
      company: enrichedPosting.company,
      applicationUrl: winner.routeReadAt
        ? (winner.pageApplyUrl ?? null)
        : (posting.applicationUrl ?? null),
      location: posting.location,
      seniority: posting.seniority,
      salaryText: posting.salaryText,
      description: posting.description,
      summary: posting.summary,
      normalizedCompensation: parseNormalizedCompensation(posting.salaryText),
    };
  }
  return applySightingRoute(enrichedPosting, winner);
}
