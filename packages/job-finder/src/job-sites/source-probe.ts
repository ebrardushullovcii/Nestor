import {
  type ProbeEvidence,
  type JobSourceProbeResult,
} from "./source-probe-evidence";

import { probeOneJobSource } from "./source-probe-single";

import type {
  ProbeJobSourcesUrlHandler,
  PublicRead,
} from "./source-probe-evidence";
import { sourceKeys } from "./source-probe-address";

import { DEFAULT_PROBE_TIMEOUT_MS } from "./source-probe-http";

type SourceProbeTurn = { signal: AbortSignal };

import { canonicalJobSiteUrl } from "@nestor/contracts";

const DEFAULT_PROBE_CONCURRENCY = 6;

// A session belongs to one turn. The conversation's handles outlive it.
// Store public observations only, before matching against the person's sites.
const turnReads = new WeakMap<
  SourceProbeTurn,
  Map<string, Promise<ProbeEvidence>>
>();

function researchReader(
  session: SourceProbeTurn,
  refresh: boolean,
): PublicRead {
  const reads =
    turnReads.get(session) ?? new Map<string, Promise<ProbeEvidence>>();
  turnReads.set(session, reads);
  const refreshed = new Set<string>();
  return async (kind, url, load) => {
    const key = `${kind}:${url}`;
    const prior = reads.get(key);
    if (prior && (!refresh || refreshed.has(key))) {
      return { ...(await prior), reusedThisTurn: true };
    }
    refreshed.add(key);
    const pending = load();
    reads.set(key, pending);
    let result: ProbeEvidence | undefined;
    try {
      result = await pending;
      return result;
    } finally {
      // A failed or superseded request must never displace a newer refresh.
      if (
        reads.get(key) === pending &&
        (!result?.reachable ||
          result.antiBotDetected ||
          result.feed?.warning ||
          session.signal.aborted ||
          (kind !== "probe" && result.evidence !== kind))
      )
        reads.delete(key);
    }
  };
}

export interface ProbeJobSourcesInput {
  urls: readonly string[];
  existingSiteUrls: readonly string[];
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  concurrency?: number | undefined;
  turn?: SourceProbeTurn;
  refresh?: boolean | undefined;
  /** Optional offline/test fixture hook replacing live feed and HTML fetches. */
  probeUrl?: ProbeJobSourcesUrlHandler | undefined;
}

export async function probeJobSources(
  input: ProbeJobSourcesInput,
): Promise<JobSourceProbeResult[]> {
  const existing = new Map<string, string[]>();
  for (const url of input.existingSiteUrls) {
    for (const key of sourceKeys(url)) {
      const matches = existing.get(key) ?? [];
      matches.push(url);
      existing.set(key, matches);
    }
  }
  const read = input.turn
    ? researchReader(input.turn, input.refresh === true)
    : undefined;
  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const concurrency = Math.max(
    1,
    Math.min(
      input.concurrency ?? DEFAULT_PROBE_CONCURRENCY,
      input.urls.length || 1,
    ),
  );

  // Deduplicate in-flight probes by canonical URL while preserving exact input order.
  const results = new Array<JobSourceProbeResult>(input.urls.length);
  const inFlight = new Map<string, Promise<JobSourceProbeResult>>();
  let nextIndex = 0;

  const runWorker = async () => {
    for (;;) {
      input.signal?.throwIfAborted();
      const index = nextIndex;
      if (index >= input.urls.length) return;
      nextIndex += 1;
      const rawUrl = input.urls[index]!;
      const dedupeKey = canonicalJobSiteUrl(rawUrl);
      if (dedupeKey && inFlight.has(dedupeKey)) {
        const shared = await inFlight.get(dedupeKey)!;
        results[index] = { ...shared, url: rawUrl };
        continue;
      }
      const promise = probeOneJobSource({
        read,
        rawUrl,
        signal: input.signal,
        timeoutMs,
        probeUrl: input.probeUrl,
      }).then((result) => {
        const existingUrls = [
          ...new Set(
            [rawUrl, result.canonicalUrl]
              .flatMap((url) => (url ? sourceKeys(url) : []))
              .flatMap((key) => existing.get(key) ?? []),
          ),
        ];
        return {
          ...result,
          existingUrls,
          alreadyAdded: existingUrls.length > 0,
        };
      });
      if (dedupeKey) inFlight.set(dedupeKey, promise);
      results[index] = await promise;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
