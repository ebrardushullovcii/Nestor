import {
  captureDiscoverySavedIdentityBasis,
  readDiscoveryPreparation,
  readPreparedSavedJobIdentity,
  writeDiscoveryPreparation,
  type SavedJob,
} from "@nestor/contracts";
import {
  compactJobIdentity,
  rememberPreparedJobIdentity,
  readPackedListingContent,
  type JobIdentityInput,
} from "./job-identity";

/**
 * A saved job's identity for matching new sightings: its own fields plus the
 * listing links its other sources showed.
 */
const sightingIdentities = new WeakMap<SavedJob, JobIdentityInput>();

export function toSightingIdentityInput(job: SavedJob): JobIdentityInput {
  const immutable = Object.isFrozen(job);
  const cached = immutable ? sightingIdentities.get(job) : undefined;
  if (cached) return cached;
  const saved = readPreparedSavedJobIdentity(job);
  const identity: JobIdentityInput = {
    source: job.source,
    sourceJobId: job.sourceJobId,
    canonicalUrl: job.canonicalUrl,
    applicationUrl: job.applicationUrl,
    providerKey: job.providerKey,
    providerBoardToken: job.providerBoardToken,
    providerIdentifier: job.providerIdentifier,
    title: job.title,
    seniority: job.seniority,
    company: job.company,
    location: job.location,
    ...(saved
      ? saved.content
        ? {
            exactContent: {
              ...saved.content,
              read: () => readPackedListingContent(saved.content!.packed),
            },
          }
        : {}
      : { description: job.description }),
    postedAt: job.postedAt,
    postedAtText: job.postedAtText,
    matchAcrossSources: true,
    alternateListingUrls: job.provenance.flatMap((entry) =>
      entry.listingUrl && entry.listingUrl !== job.canonicalUrl
        ? [entry.listingUrl]
        : [],
    ),
  };
  if (saved) rememberPreparedJobIdentity(identity, saved);
  const preparation = readDiscoveryPreparation(job);
  if (preparation && !saved)
    writeDiscoveryPreparation(identity, {
      ...(preparation.content ? { content: preparation.content } : {}),
      ...(preparation.identity ? { identity: preparation.identity } : {}),
    });
  // The run's indexes keep identity facts, never a saved row's large text or
  // its unrelated fingerprints/normalized posting. Compressed evidence is
  // inflated only to prove an actual content-alias collision.
  const compact = compactJobIdentity(identity);
  if (!saved && !immutable) {
    const content = compact.exactContent;
    const keys = readDiscoveryPreparation(compact)!.identity!;
    writeDiscoveryPreparation(job, {
      savedIdentity: {
        basis: captureDiscoverySavedIdentityBasis(job),
        value: {
          version: 1,
          local: keys.local,
          acrossSources: keys.acrossSources,
          content: content?.packed
            ? { digest: content.digest, packed: content.packed }
            : null,
        },
      },
    });
  }
  if (immutable) {
    sightingIdentities.set(job, compact);
  }
  return compact;
}
