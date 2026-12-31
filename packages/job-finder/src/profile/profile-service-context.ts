import { jobSiteTarget } from "@nestor/contracts";

import type { ProfileContext } from "../shared/profile-context";

import type { ProfileServiceOptions } from "./profile-service-options";

export function createProfileServiceContext(options: ProfileServiceOptions) {
  const { repository, jobSites, browserRuntime } = options;
  const activeSourceDebugAbortControllerRef = {
    current: null as AbortController | null,
  };
  const activeSourceDebugPromiseRef = {
    current: null as Promise<unknown> | null,
  };
  const ctx: ProfileContext = {
    ...(jobSites ? { jobSites } : {}),
    aiClient: options.aiClient,
    ...(options.visionProvider
      ? { visionProvider: options.visionProvider }
      : {}),
    browserRuntime,
    documentManager: options.documentManager,
    repository,
    ...(options.readSavedAnswers
      ? { readSavedAnswers: options.readSavedAnswers }
      : {}),
    ...(options.hasRunJobSearch
      ? { hasRunJobSearch: options.hasRunJobSearch }
      : {}),
    ...(options.approvedResumeJobIds
      ? { approvedResumeJobIds: options.approvedResumeJobIds }
      : {}),
    activeSourceDebugExecutionIdRef: { current: null },
    activeSourceDebugAbortControllerRef,
    activeSourceDebugPromiseRef,
    activeResumeVisionRunIds: new Set(),
    backgroundWork: new Set(),
    saveJobSiteMetadata(targetId, updater, runtime) {
      return Promise.resolve().then(() => {
        const site = jobSites?.get(Number(targetId));
        if (!site || !jobSites)
          throw new Error(`Unknown job site '${targetId}'.`);
        const next = updater(jobSiteTarget(site));
        const saved = jobSites.record(site.id, {
          ...runtime,
          instructionStatus: next.instructionStatus,
          validatedInstructionId: next.validatedInstructionId,
          draftInstructionId: next.draftInstructionId,
          lastDebugRunId: next.lastDebugRunId,
          lastVerifiedAt: next.lastVerifiedAt,
          staleReason: next.staleReason,
        });
        return jobSiteTarget(saved!);
      });
    },
    persistSourceDebugRun: (run) => repository.upsertSourceDebugRun(run),
    async openRunBrowserSession(source, sessionOptions) {
      await browserRuntime.openSession(source, sessionOptions);
    },
  };

  return ctx;
}
