import { createHttpPageReader } from "@nestor/browser-runtime";
import type { JobDetail, ReadDiscoveryPostingPage } from "@nestor/contracts";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export function createApplicationListingEvidence({
  deps,
}: {
  deps: ApplicationServiceDeps;
}) {
  let sharedHttpPageReader: ReadDiscoveryPostingPage | null =
    deps.readHttpPage ?? null;
  const getHttpPageReader = (): ReadDiscoveryPostingPage => {
    sharedHttpPageReader ??= createHttpPageReader();
    return sharedHttpPageReader;
  };
  const listingDiscovery = (job: JobDetail) => {
    const first = [...job.sightings].sort((a, b) =>
      a.seenAt.localeCompare(b.seenAt),
    )[0];
    return {
      label: first?.sourceLabel ?? job.sourceLabel,
      // Site settings are editable; only the historical sighting is evidence.
      url: first?.url ?? job.url,
    };
  };
  return { getHttpPageReader, listingDiscovery };
}
