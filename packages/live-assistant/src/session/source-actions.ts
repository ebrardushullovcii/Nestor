import type { LiveSourceFacts, LiveSourcesPatch } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { sourceFacts } from "./call-sources";
import type { ResolveJob, SessionController } from "./session-controller";

export interface SourceActions {
  /** Changes what the running call's next answers know. */
  readonly setSources: (patch: LiveSourcesPatch) => void;
  /** What a call with this job, or without one, could use. */
  readonly sourceFacts: (jobId: number | null) => LiveSourceFacts;
}

export const sourceActions = (
  services: LiveServices,
  session: Pick<SessionController, "context">,
  resolveJob: ResolveJob | undefined,
): SourceActions => ({
  setSources: (patch) => session.context.setSources(patch),
  sourceFacts(jobId) {
    const job = jobId ? resolveJob?.(jobId, false).job : undefined;
    return sourceFacts(services, job, services.readCv(job?.id));
  },
});
