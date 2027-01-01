import {
  type DiscoveryFeedTask,
  type DiscoveryFeedResult,
  type JobPosting,
  readDiscoveryPreparation,
  readPreparedMatchAssessmentPostingFingerprint,
  computeMatchAssessmentPostingFingerprint,
} from "@nestor/contracts";
import {
  PUBLIC_API_RESPONSE_ADAPTERS,
  parsePublicApiJobRecords,
} from "./public-provider-payload";
import {
  isExactProviderJobTarget,
  toProviderJobPosting,
} from "./public-provider-posting";
import { yieldToEventLoop } from "@nestor/core";
import {
  prepareDiscoveryPosting,
  prepareBodySalaryRange,
} from "../../matching/discovery-posting-preparation";
import { toProviderAwarePosting } from "./discovery-posting-normalization";
import { prepareJobIdentity } from "@nestor/job-list-policy/identity";
import { createDiscoveryListingFingerprints } from "../../matching/workspace-discovery-ledger";
import { isDeepStrictEqual } from "node:util";

const PROVIDER_API_JOBS_PER_TURN = 25;

/**
 * Ends a feed request that went quiet: no answer and no body bytes for
 * `quietMs`. Time the main process
 * spent on other work does not count as quiet: when the timer comes due it
 * first lets the network events waiting behind that work run (one turn of
 * the event loop) and ends the request only if none of them moved it. A busy
 * search used to time out feeds whose bytes had already arrived.
 */
/** The feed's JSON, read chunk by chunk so each chunk counts as progress. */
export async function preparePublicProviderFeed(
  task: DiscoveryFeedTask,
): Promise<DiscoveryFeedResult> {
  const provider = task.intelligence.provider;
  const adapter =
    provider &&
    PUBLIC_API_RESPONSE_ADAPTERS[
      provider.key as keyof typeof PUBLIC_API_RESPONSE_ADAPTERS
    ];
  if (!provider || !adapter)
    throw new Error("No public provider reader is configured.");
  const parsed = parsePublicApiJobRecords(
    JSON.parse(
      typeof task.payload === "string"
        ? task.payload
        : new TextDecoder().decode(task.payload),
    ) as unknown,
    adapter,
  );
  const records = parsed.records.sort(
    (left, right) =>
      Number(isExactProviderJobTarget(right, task.target.startingUrl)) -
      Number(isExactProviderJobTarget(left, task.target.startingUrl)),
  );
  const jobs: JobPosting[] = [];
  const preparations: DiscoveryFeedResult["preparations"] = [];
  for (const [position, record] of records.entries()) {
    if (position % PROVIDER_API_JOBS_PER_TURN === 0) await yieldToEventLoop();
    const raw = toProviderJobPosting(record, {
      target: task.target,
      source: task.source,
      provider,
      artifact: { intelligence: task.intelligence },
    });
    if (!raw) continue;
    if (task.prepareForDiscovery) prepareDiscoveryPosting(raw);
    const posting = task.prepareForDiscovery
      ? toProviderAwarePosting({
          posting: raw,
          target: task.target,
          collectionMethod: "api",
          discoveryMethod: "public_api",
          intelligence: task.intelligence,
          adapterKind: task.source,
        })
      : raw;
    jobs.push(raw);
    if (task.prepareForDiscovery) {
      const preparedContent = readDiscoveryPreparation(posting)!.content!.value;
      const content = preparedContent
        ? { digest: preparedContent.digest, packed: preparedContent.packed! }
        : null;
      const keys = prepareJobIdentity(posting);
      const fingerprints = createDiscoveryListingFingerprints(posting);
      const rawContent = readDiscoveryPreparation(raw)!.content!.value;
      const screeningContent = rawContent
        ? { digest: rawContent.digest, packed: rawContent.packed! }
        : null;
      const normalized: Partial<JobPosting> = {};
      for (const field of Object.keys(posting) as Array<keyof JobPosting>) {
        if (!isDeepStrictEqual(raw[field], posting[field]))
          Object.assign(normalized, { [field]: posting[field] });
      }
      preparations.push({
        normalized,
        fingerprints,
        keys,
        screeningKeys: prepareJobIdentity(raw),
        screeningFingerprints: createDiscoveryListingFingerprints(raw),
        content,
        screeningContent,
        bodySalaryRange: prepareBodySalaryRange(posting),
        screeningBodySalaryRange: prepareBodySalaryRange(raw),
        matchAssessmentPostingFingerprint:
          readPreparedMatchAssessmentPostingFingerprint(posting) ??
          computeMatchAssessmentPostingFingerprint(posting),
        screeningMatchAssessmentPostingFingerprint:
          readPreparedMatchAssessmentPostingFingerprint(raw) ??
          computeMatchAssessmentPostingFingerprint(raw),
      });
    }
  }
  return {
    jobs,
    skippedMalformedCount:
      parsed.skippedMalformedCount + records.length - jobs.length,
    preparations,
  };
}
