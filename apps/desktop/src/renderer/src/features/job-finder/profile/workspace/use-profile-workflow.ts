import type { PendingKey } from "./use-profile-workflow-runner";
import {
  useProfileWorkflowMessages,
  useProfileWorkflowRunner,
} from "./use-profile-workflow-runner";
import {
  useProfileResumeImportState,
  buildResumeImportActions,
} from "../resume/profile-resume-import-actions";
import {
  useProfileSiteCheckState,
  useProfileSiteCheckActions,
} from "../sites/use-profile-site-checks";
import { useProfileWorkflowReader } from "./use-profile-workflow-reader";
import { buildProfileWorkflowActions } from "./profile-workflow-actions";

/**
 * Guided setup, resume import and site checks for Profile and setup. Reads
 * the small setup and import state from the store, follows later changes,
 * and reports each step's outcome as one sentence.
 */
export function useProfileWorkflow(
  options: { siteInstructions?: boolean } = {},
) {
  const messages = useProfileWorkflowMessages();
  const resume = useProfileResumeImportState();
  const sites = useProfileSiteCheckState();
  const reader = useProfileWorkflowReader(resume, sites.setSiteInstructions);
  const siteActions = useProfileSiteCheckActions(
    reader,
    sites,
    messages.setMessage,
    options,
  );
  const runner = useProfileWorkflowRunner(reader, messages.setMessage);
  return {
    state: reader.state,
    error: reader.error,
    ...messages,
    ...buildResumeImportActions(resume, reader, runner.run),
    siteInstructions: sites.siteInstructions,
    bulkSiteCheck: sites.bulkSiteCheck,
    ...siteActions,
    refresh: reader.refresh,
    isPending: (key: PendingKey) =>
      runner.pending.has(key) ||
      (key.startsWith("site:") &&
        sites.pendingSiteIds.has(key.slice("site:".length))),
    ...buildProfileWorkflowActions(runner.run),
  };
}

export type ProfileWorkflow = ReturnType<typeof useProfileWorkflow>;

export { describeBulkSiteCheck } from "../sites/profile-site-check-store";

export type { BulkSiteCheckTarget } from "../sites/profile-site-check-store";
