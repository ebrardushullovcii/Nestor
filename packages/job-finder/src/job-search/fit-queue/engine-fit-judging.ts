import { fitWireContext } from "./fit-input";
import {
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { withTraceScope } from "@nestor/core/run-trace";
import { fitJobs } from "@nestor/browser-agent";
import { type JobSearchEngine } from "../discovery/engine-contract";
import { type SearchModel } from "../discovery/engine-dependencies";

export function bindFitJudging({
  client,
  modelContext,
  onUsage,
}: SearchModel): JobSearchEngine["fitJobs"] {
  return (input) => {
    const fitSourceIds = [
      ...new Set(
        input.jobs.flatMap((job) =>
          job.sightings.map((sighting) => sighting.sourceId),
        ),
      ),
    ];
    const fitSiteId =
      fitSourceIds.length === 1 ? parseUsageSiteId(fitSourceIds[0]) : null;
    const fitJobId =
      input.jobs.length === 1 ? (input.jobs[0]?.id ?? null) : null;
    return withModelUsageContext(
      { siteId: fitSiteId, jobId: fitJobId, applicationId: null },
      () =>
        withTraceScope(
          {
            sourceId: undefined,
            sourceUrl: undefined,
            listingUrl: undefined,
            sourceIds: fitSourceIds,
            jobIds: input.jobs.map((job) => job.id),
          },
          () =>
            fitJobs({
              ...modelContext(),
              client,
              conversationKey: modelConversationKeys.fitJudging(
                input.context.profile,
              ),
              ...input,
              onUsage: (usage, stage) => {
                onUsage(usage, stage);
                input.onUsage?.(usage);
              },
              ...fitWireContext(input.context),
            }),
        ),
    );
  };
}
