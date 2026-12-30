import { speedLevelOf, type JobDetail } from "@nestor/contracts";
import { reportSelfLimitHit } from "@nestor/core";
import { runTraceEnabled, withTraceScope } from "@nestor/core/run-trace";
import { createPreferencesStore, type JobStore } from "@nestor/db/job-store";
import { type FitLane } from "./fit-queue-contract";

const BACKGROUND_FIT_IDLE_LIMIT = { standard: 4, faster: 8, maximum: 12 };

/**
 * True when SQLite has any application actively running or submitting.
 * Used as the default Apply-activity check when no live ApplicationService
 * hook is wired.
 */
export function hasActiveApplyWork(store: JobStore): boolean {
  return Boolean(
    store
      .sql(
        "SELECT 1 FROM applications WHERE state IN ('running', 'submitting') LIMIT 1",
      )
      .get(),
  );
}

export function createRecoveryFitLimit(
  store: JobStore,
  throttled: () => boolean,
  isApplyActive: () => boolean = () => hasActiveApplyWork(store),
): (lane: FitLane) => number | undefined {
  const { settings } = createPreferencesStore(store);
  return (lane) => {
    if (isApplyActive()) return 0;
    if (throttled()) return 1;
    if (lane !== "background") return undefined;
    return BACKGROUND_FIT_IDLE_LIMIT[speedLevelOf(settings.read())];
  };
}

/**
 * A limit on fit scoring is recorded under the sources of the listings it
 * concerns, as their fit calls are, so evidence for a run that shares the
 * trace (an application beside the search) leaves it out.
 */
export function reportFitLimit(
  jobs: readonly (JobDetail | null | undefined)[],
  hit: Parameters<typeof reportSelfLimitHit>[0],
): void {
  if (!runTraceEnabled()) return reportSelfLimitHit(hit);
  withTraceScope(
    {
      sourceId: undefined,
      sourceUrl: undefined,
      sourceIds: [
        ...new Set(
          jobs.flatMap(
            (job) => job?.sightings.map((sighting) => sighting.sourceId) ?? [],
          ),
        ),
      ],
    },
    () => reportSelfLimitHit(hit),
  );
}
