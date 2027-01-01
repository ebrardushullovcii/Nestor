import {
  type PublicProviderCollectionInput,
  type PublicProviderFeedStatus,
  createFeedRequest,
  ProviderApiStatusError,
  waitBeforeRetry,
  describeProviderFailure,
} from "./public-provider-feed-request";
import {
  type JobPosting,
  type DiscoveryFeedResult,
  DISCOVERY_READER_LOST_ERROR,
} from "@nestor/contracts";
import { PUBLIC_API_RESPONSE_ADAPTERS } from "./public-provider-payload";
import {
  getDiscoveryFeedExecutor,
  rememberPreparedDiscoveryPosting,
} from "./discovery-feed-executor";
import { preparePublicProviderFeed } from "./public-provider-feed-preparation";

import {
  rememberPreparedListingContent,
  rememberPreparedJobIdentity,
} from "../../matching/job-identity";
import { rememberPreparedBodySalaryRange } from "../../matching/discovery-posting-preparation";
import { rememberDiscoveryListingFingerprints } from "../../matching/workspace-discovery-ledger";

export async function collectPublicProviderJobs(
  input: PublicProviderCollectionInput,
): Promise<{
  jobs: JobPosting[];
  warning: string | null;
  pagesCovered?: number;
  httpStatus?: number;
}> {
  const provider = input.artifact.intelligence.provider;
  if (!provider || provider.apiAvailability !== "available") {
    return {
      jobs: [],
      warning: "No public provider API is configured for this source.",
      pagesCovered: 0,
    };
  }

  let pagesCovered = 0;
  const status: PublicProviderFeedStatus = { httpStatus: undefined };
  try {
    const responseAdapter =
      PUBLIC_API_RESPONSE_ADAPTERS[
        provider.key as keyof typeof PUBLIC_API_RESPONSE_ADAPTERS
      ];
    if (!(responseAdapter && provider.publicApiUrlTemplate)) {
      return {
        jobs: [],
        warning: `${provider.label} API collection is not implemented yet for this provider.`,
        pagesCovered,
      };
    }
    const publicApiUrl = provider.publicApiUrlTemplate;
    const requestFeed = createFeedRequest(input, publicApiUrl, status);

    pagesCovered += 1;
    let payload: Uint8Array;
    for (;;) {
      try {
        payload = await requestFeed();
        break;
      } catch (error) {
        input.signal?.throwIfAborted();
        assertProviderRetry(error);
        await waitBeforeRetry(error.retryAfterMs, input.signal);
      }
    }

    const execute = getDiscoveryFeedExecutor() ?? preparePublicProviderFeed;
    const feed = {
      target: input.target,
      intelligence: input.artifact.intelligence,
      source: input.source,
      prepareForDiscovery: input.prepareForDiscovery ?? false,
    };
    const parsing = execute({ ...feed, payload }, input.signal);
    payload = new Uint8Array(0);
    let parsedPublicApiRecords: DiscoveryFeedResult;
    try {
      parsedPublicApiRecords = await parsing;
    } catch (error) {
      if (
        input.signal?.aborted ||
        !(error instanceof Error) ||
        error.name !== DISCOVERY_READER_LOST_ERROR
      )
        throw error;
      // The lost reader took the transferred bytes; read this feed here.
      parsedPublicApiRecords = await preparePublicProviderFeed({
        ...feed,
        payload: await requestFeed(),
      });
    }
    input.signal?.throwIfAborted();
    const jobs = rememberFeedPreparations(parsedPublicApiRecords);

    return {
      pagesCovered,
      ...(status.httpStatus !== undefined
        ? { httpStatus: status.httpStatus }
        : {}),
      jobs,
      warning: skippedProviderJobsWarning(parsedPublicApiRecords),
    };
  } catch (error) {
    rethrowAbortedFeed(input.signal, error);

    return {
      jobs: [],
      pagesCovered,
      warning: describeProviderFailure(error),
      ...(status.httpStatus !== undefined
        ? { httpStatus: status.httpStatus }
        : {}),
    };
  }
}

function assertProviderRetry(
  error: unknown,
): asserts error is ProviderApiStatusError & { retryAfterMs: number } {
  if (
    !(error instanceof ProviderApiStatusError) ||
    !(error.status === 408 || error.status === 429 || error.status >= 500) ||
    error.retryAfterMs === null ||
    error.retryAfterMs <= 0
  )
    throw error;
}

function skippedProviderJobsWarning(
  parsedPublicApiRecords: DiscoveryFeedResult,
): string | null {
  return parsedPublicApiRecords.skippedMalformedCount > 0
    ? `${parsedPublicApiRecords.skippedMalformedCount} ${parsedPublicApiRecords.skippedMalformedCount === 1 ? "job" : "jobs"} in this board's list could not be read and ${parsedPublicApiRecords.skippedMalformedCount === 1 ? "was" : "were"} skipped.`
    : null;
}

function rethrowAbortedFeed(signal: AbortSignal | undefined, error: unknown) {
  if (signal?.aborted) throw error;
}

export function rememberFeedPreparations(
  parsedPublicApiRecords: DiscoveryFeedResult,
) {
  const { jobs, preparations } = parsedPublicApiRecords;
  for (const [position, preparation] of preparations.entries()) {
    const raw = jobs[position]!;
    const job = { ...raw, ...preparation.normalized };
    rememberPreparedDiscoveryPosting(raw, job);
    rememberPreparedListingContent(job, preparation.content);
    rememberPreparedListingContent(raw, preparation.screeningContent);
    rememberPreparedJobIdentity(job, preparation.keys);
    rememberPreparedJobIdentity(raw, preparation.screeningKeys);
    rememberPreparedBodySalaryRange(job, preparation.bodySalaryRange);
    rememberPreparedBodySalaryRange(raw, preparation.screeningBodySalaryRange);
    rememberDiscoveryListingFingerprints(
      job,
      preparation.fingerprints,
      preparation.matchAssessmentPostingFingerprint,
    );
    rememberDiscoveryListingFingerprints(
      raw,
      preparation.screeningFingerprints,
      preparation.screeningMatchAssessmentPostingFingerprint,
    );
  }
  return jobs;
}
