import * as C from "@nestor/contracts";
import { action } from "./action-registration";

export const PROFILE_ACTIONS = {
  "save-profile": action(
    C.CandidateProfileSchema,
    {
      group: "profile",
      safety: "confirm",
      description: "Save the complete profile.",
    },
    (i, c) => c.service.saveProfile(i),
    { name: "edit_profile", custom: true },
  ),
  "save-workspace-inputs": action(
    C.SaveJobFinderWorkspaceInputSchema,
    {
      group: "profile",
      safety: "confirm",
      description: "Save profile and search preferences together.",
    },
    async (i, c) => {
      let result = await c.service.saveProfileAndSearchPreferences(
        i.profile,
        i.searchPreferences,
      );
      if (i.settings) result = await c.service.saveSettings(i.settings);
      return result;
    },
    { name: "edit_profile", custom: true },
  ),
  "save-search-preferences": action(
    C.JobSearchPreferencesSchema,
    {
      group: "profile",
      safety: "confirm",
      description: "Save all search preferences and sources.",
    },
    (i, c) => c.service.saveSearchPreferences(i),
    { name: "edit_profile", custom: true },
  ),
  "analyze-profile-from-resume": action(
    C.JobFinderEmptyActionInputSchema,
    {
      group: "profile",
      safety: "local",
      description: "Analyze the imported resume again.",
    },
    (_i, c) => c.service.analyzeProfileFromResume(),
  ),
  "save-profile-setup-state": action(
    C.ProfileSetupStateSchema,
    {
      group: "profile",
      safety: "local",
      description: "Save guided setup progress.",
    },
    (i, c) => c.service.saveProfileSetupState(i),
    { name: "finish_profile_setup", custom: true },
  ),
  "apply-profile-setup-review-action": action(
    C.JobFinderProfileSetupReviewActionInputSchema,
    {
      group: "profile",
      safety: "local",
      description: "Keep or dismiss an import suggestion.",
    },
    (i, c) =>
      c.service.applyProfileSetupReviewAction(
        i.reviewItemId,
        i.action,
        i.options,
      ),
    { name: "resolve_import_suggestion", custom: true },
  ),
  "apply-resume-timeline-repair-action": action(
    C.JobFinderResumeTimelineRepairActionInputSchema,
    {
      group: "profile",
      safety: "local",
      description:
        "Accept, reject or undo a work-history timeline repair proposal (use runId and proposalId from read_profile).",
    },
    (i, c) =>
      c.service.applyResumeTimelineRepairAction(
        i.runId,
        i.proposalId,
        i.action,
      ),
  ),
  "undo-profile-revision": action(
    C.JobFinderUndoProfileRevisionInputSchema,
    {
      group: "profile",
      safety: "confirm",
      description: "Restore a saved profile revision.",
    },
    (i, c) => c.service.undoProfileRevision(i.revisionId),
  ),
};
