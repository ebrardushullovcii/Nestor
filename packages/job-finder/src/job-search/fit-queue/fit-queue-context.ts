import { abortable } from "../discovery/search-concurrency";
import { fitContextInput } from "./fit-input";
import { type JobDetail } from "@nestor/contracts";
import { type FitQueueConfig } from "./fit-queue-contract";

export function bindFitContext(
  {
    deps,
    requests,
    context,
    settings,
  }: Pick<FitQueueConfig, "deps" | "requests" | "context" | "settings">,
  cutoff: number | null,
) {
  const liveContext = async () => {
    while (true) {
      requests.signal.throwIfAborted();
      const revision = deps.store.fitRevision();
      const current = await abortable(deps.readContext(), requests.signal);
      if (revision !== deps.store.fitRevision()) continue;
      return {
        revision,
        current: {
          ...current,
          remoteCountsAsAnyLocation:
            deps.readRemoteCountsAsAnyLocation?.() ??
            current.remoteCountsAsAnyLocation ??
            context.remoteCountsAsAnyLocation ??
            true,
        },
      };
    }
  };
  const eligible = (job: JobDetail | null): job is JobDetail =>
    Boolean(
      job &&
      job.stage !== "shortlisted" &&
      job.stage !== "resume" &&
      job.stage !== "applied" &&
      job.hideOwner !== "closed_listing" &&
      (job.fitScore === null || job.fitStale) &&
      !job.stageNote?.startsWith("Closed:") &&
      !(
        job.stage === "hidden" &&
        job.fitScore === null &&
        cutoff !== null &&
        job.postedAt &&
        Date.parse(job.postedAt) < cutoff
      ),
    );
  const overhead =
    Math.ceil(
      JSON.stringify(fitContextInput(context, settings?.note)).length / 3.5,
    ) + 1800;
  const estimate = (job: JobDetail) =>
    Math.ceil(
      (job.description.length + job.title.length + job.location.length) / 3.5,
    ) + 500;
  return { liveContext, eligible, overhead, estimate };
}

export type FitQueueContext = ReturnType<typeof bindFitContext>;

export function fitPostingCutoff(settings: FitQueueConfig["settings"]) {
  return !settings || settings.postedWithin === "any"
    ? null
    : Date.now() - (settings.postedWithin === "week" ? 7 : 30) * 86_400_000;
}
