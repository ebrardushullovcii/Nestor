import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { ApplicationStore } from "@nestor/db/applications";
import { decideFactsRecheck } from "../preparation/facts-recheck";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { createLifecycleState } from "../queue/application-workers";
import { APPLICATION_FACTS_QUIET_MS } from "../preparation/application-facts-cutoff";

type CreateWaitingFormRecheckInput = {
  access: () => AiAccessWatch;
  readPaused: () => Promise<boolean>;
  applications: ApplicationStore;
  offline: () => boolean;
  deps: ApplicationServiceDeps;
  wake: () => void;
  onError: (error: unknown) => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createWaitingFormRecheck({
  access,
  readPaused,
  applications,
  offline,
  deps,
  wake,
  onError,
  lifecycleState,
}: CreateWaitingFormRecheckInput) {
  /**
   * Once the person's facts settle after a change, the model reviews every
   * waiting form against what changed and names the ones to reopen; only
   * those run again. A review that fails is reported and tried again.
   */
  let reviewingFacts = false;
  let factsReviewRetryAt = 0;
  const reviewWaitingForms = async (): Promise<void> => {
    if (
      lifecycleState.stopped ||
      reviewingFacts ||
      Date.now() < factsReviewRetryAt
    )
      return;
    if (access().status() === "blocked") return;
    reviewingFacts = true;
    try {
      if (
        lifecycleState.stopped ||
        (await readPaused()) ||
        access().status() === "blocked"
      )
        return;
      const review = applications.factsRecheck.review(
        Date.now() - APPLICATION_FACTS_QUIET_MS,
      );
      if (!review) return;
      if (review.applications.length > 0 && offline()) return;
      const reopen = !review.applications.length
        ? []
        : deps.aiClient.chatWithTools
          ? (await decideFactsRecheck({ aiClient: deps.aiClient, review })).map(
              (entry) => entry.applicationId,
            )
          : // No model to judge: every form with something new reads it.
            review.applications.map((form) => form.applicationId);
      if (lifecycleState.stopped) return;
      const reopened = applications.factsRecheck.record(
        review.revision,
        review.considered,
        reopen,
      );
      if (reopened.length && !(await readPaused())) wake();
    } catch (error) {
      factsReviewRetryAt = Date.now() + 60_000;
      if (!lifecycleState.stopped) onError(error);
    } finally {
      reviewingFacts = false;
    }
  };
  return { reviewWaitingForms };
}
