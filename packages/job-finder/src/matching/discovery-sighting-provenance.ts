import {
  type JobPosting,
  type SavedJob,
  type SavedJobDiscoveryProvenance,
} from "@nestor/contracts";
import { attributeLegacySighting } from "./listing-sightings";

function uniqueProvenance(
  values: readonly SavedJobDiscoveryProvenance[],
): SavedJobDiscoveryProvenance[] {
  const kept = new Map<string, SavedJobDiscoveryProvenance>();

  for (const parsed of values) {
    const key = `${parsed.targetId}:${parsed.adapterKind}:${parsed.resolvedAdapterKind ?? "none"}:${parsed.startingUrl}`;
    const first = kept.get(key);
    if (!first) {
      kept.set(key, parsed);
      continue;
    }
    kept.set(key, mergeSighting(first, parsed));
  }

  return [...kept.values()];
}

function mergeSighting(
  first: SavedJobDiscoveryProvenance,
  parsed: SavedJobDiscoveryProvenance,
): SavedJobDiscoveryProvenance {
  const route =
    parsed.listingUrl === first.listingUrl &&
    parsed.routeReadAt &&
    (!first.routeReadAt ||
      Date.parse(parsed.routeReadAt) > Date.parse(first.routeReadAt))
      ? parsed
      : first;
  // The first sighting per source keeps its discovery time; a later one only
  // fills in what the first did not record (older provenance had no links).
  return {
    ...first,
    listingFacts:
      parsed.listingUrl === first.listingUrl
        ? (parsed.listingFacts ?? first.listingFacts)
        : first.listingFacts,
    listingUrl: first.listingUrl ?? parsed.listingUrl ?? null,
    ...sightingApplyFields(route, first, parsed),
    sourceJobId: first.sourceJobId ?? parsed.sourceJobId ?? null,
    applyPath: first.applyPath ?? parsed.applyPath ?? null,
    pageApplyUrl: route.routeReadAt
      ? (route.pageApplyUrl ?? null)
      : (first.pageApplyUrl ?? parsed.pageApplyUrl ?? null),
    routeReadAt: route.routeReadAt ?? null,
  };
}

function sightingApplyFields(
  route: SavedJobDiscoveryProvenance,
  first: SavedJobDiscoveryProvenance,
  parsed: SavedJobDiscoveryProvenance,
) {
  return {
    applicationUrl: route.routeReadAt
      ? (route.pageApplyUrl ?? null)
      : first.listingUrl
        ? (first.applicationUrl ?? null)
        : (parsed.applicationUrl ?? null),
  };
}

// Enrich before assessing so the stored assessment fingerprint describes
// exactly the content this merge persists. Enrichment derives fields the
// fingerprint covers (keyword signals, screening hints, ATS provider);
// assessing the raw posting instead stamps a fingerprint that can never
// match the persisted job, forcing a full re-score of every staged job on
// the next discovery run.
// The job's listing and application link come from one sighting chosen
// by a rule that ignores merge order (ADR 0030), not from whichever
// source reported last. Settle it before assessing, for the same reason.
export function mergePostingProvenance(
  posting: JobPosting,
  existingJob: SavedJob | undefined,
  provenanceBuilder: (posting: JobPosting) => SavedJobDiscoveryProvenance,
): SavedJobDiscoveryProvenance[] {
  const builtProvenance = provenanceBuilder(posting);
  const provenance: SavedJobDiscoveryProvenance = {
    ...builtProvenance,
    listingFacts: {
      title: posting.title,
      company: posting.company,
      location: posting.location,
      salaryText: posting.salaryText,
      seniority: posting.seniority,
      description: posting.description,
      summary: posting.summary,
    },
    listingUrl: builtProvenance.listingUrl ?? posting.canonicalUrl,
    applicationUrl:
      builtProvenance.applicationUrl ?? posting.applicationUrl ?? null,
    sourceJobId: builtProvenance.sourceJobId ?? posting.sourceJobId,
    applyPath: builtProvenance.applyPath ?? posting.applyPath,
  };
  return uniqueProvenance([
    ...(existingJob
      ? attributeLegacySighting(existingJob.provenance, existingJob)
      : []),
    provenance,
  ]);
}
