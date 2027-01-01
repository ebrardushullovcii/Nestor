import type { ListingCard } from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";
import type {
  PipelineInput,
  PipelineStore,
} from "../discovery/pipeline-context";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function createMissingSourceReport(
  input: Pick<PipelineInput, "searchId" | "onMissingSource">,
) {
  let missingSourceTotal = 0;
  const missingSourceBySource = new Map<string, number>();
  const noteMissingSource = (
    stage: string,
    sourceId: string,
    count: number,
    {
      cards = [],
      indexUrl,
    }: { cards?: readonly ListingCard[]; indexUrl?: string } = {},
  ) => {
    if (count <= 0) return;
    missingSourceTotal += count;
    missingSourceBySource.set(
      sourceId,
      (missingSourceBySource.get(sourceId) ?? 0) + count,
    );
    const urls = cards.slice(0, 10).map((card) => card.url);
    traceEvent("search_missing_source", {
      searchId: input.searchId,
      stage,
      sourceId,
      count,
      totalSkipped: missingSourceTotal,
      ...(urls.length ? { urls } : {}),
      ...(indexUrl ? { indexUrl } : {}),
    });
    input.onMissingSource?.({
      stage,
      sourceId,
      count,
      urls,
      ...(indexUrl ? { indexUrl } : {}),
    });
  };

  return {
    noteMissingSource,
    missingSourceSkipped: () => ({
      total: missingSourceTotal,
      bySource: Object.fromEntries(missingSourceBySource),
    }),
  };
}

export function createKnownSightings(
  input: Pick<PipelineInput, "searchId" | "count">,
  durable: PipelineStore,
  record: ReturnType<JobSearchRunnerDeps["store"]["searches"]["get"]>,
) {
  const previouslySaved = new Set(
    record?.alreadySaved ? durable.knownSightings(input.searchId) : [],
  );
  const countPreviouslySaved = (ids: readonly number[]) => {
    const before = previouslySaved.size;
    for (const id of ids) previouslySaved.add(id);
    if (previouslySaved.size > before) {
      durable.recordKnownSightings(input.searchId, ids);
      input.count({ alreadySaved: previouslySaved.size - before });
    }
  };

  return countPreviouslySaved;
}
