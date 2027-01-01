import { aiAccessNeedsYouBlocks } from "@nestor/ai-providers/access-state";
import { needsYouWorkload, type NeedsYouCounts } from "@nestor/contracts";
import { plural } from "../tools/job-and-tool-display";

/**
 * Account steps live outside the job store. Only a person's own key adds
 * a step, just as in the sidebar. Keep the provider's raw reply and links
 * in the account card.
 */
export function assistantNeedsYouWorkload(counts: NeedsYouCounts) {
  const jobs = needsYouWorkload(counts);
  const aiAccountSteps = aiAccessNeedsYouBlocks()
    .filter(({ owner }) => owner === "person")
    .map(({ provider, reason, since, message }) => ({
      provider,
      reason,
      since,
      message,
    }));
  const workload = {
    ...jobs,
    aiAccountSteps: aiAccountSteps.length,
    total: jobs.total + aiAccountSteps.length,
  };
  const extras = [
    jobs.siteSetupSteps ? plural(jobs.siteSetupSteps, "job site setup") : null,
    aiAccountSteps.length
      ? plural(aiAccountSteps.length, "AI account step")
      : null,
  ]
    .filter(Boolean)
    .join(" and ");
  const summary = workload.total
    ? plural(workload.total, "step") + (extras ? `, including ${extras}` : "")
    : workload.parked
      ? "no active steps"
      : "nothing waiting";
  return { workload, aiAccountSteps, summary };
}
