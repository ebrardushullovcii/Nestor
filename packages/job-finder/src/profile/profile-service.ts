import {
  type JobPosting,
  type ProfileSetupReviewAction,
  type ProfileSetupReviewActionOptions,
  type ResumeTimelineRepairAction,
} from "@nestor/contracts";

export {
  createSiteProfileService,
  type SiteProfileService,
} from "../job-sites/site-profile-service";

import { persistResumeTimelineRepairAction } from "../resume-import/saved-profile/resume-timeline-repair";
import {
  createWorkspaceAssistantEditMethods,
  type AssistantProfileEditResult,
  type AssistantUndoResult,
} from "./editing/workspace-assistant-edit-methods";

import { createWorkspaceProfileCopilotMethods } from "./editing/workspace-profile-copilot-methods";
import { createWorkspaceProfileSetupContextHelpers } from "./setup-review/workspace-profile-setup-context";
import { createWorkspaceProfileSetupReviewMethods } from "./setup-review/workspace-profile-setup-review-methods";

import { createProfileServiceContext } from "./profile-service-context";
import { createProfileSaveMethods } from "./settings/profile-save-methods";
import {
  createProfileSettingsMethods,
  createWorkspaceBehaviorMethods,
} from "./settings/profile-settings-methods";
import { createProfileSiteCheckMethods } from "./settings/profile-site-check-methods";
import { createProfileImportLifecycle } from "./setup-review/profile-import-lifecycle";
import {
  createResumeImportMethod,
  createResumeAnalysisMethod,
  createResumeImportStateMethods,
} from "./setup-review/profile-resume-import-methods";
import type { ProfileServiceOptions } from "./profile-service-options";
export type { ProfileServiceOptions } from "./profile-service-options";

/**
 * Profile work: resume import, guided setup, profile and settings saves, the
 * assistant's profile edits and site checks. Each writes the job store and
 * answers with what it did, never a whole-workspace view.
 */
export function createProfileService(options: ProfileServiceOptions) {
  const { repository } = options;
  const ctx = createProfileServiceContext(options);
  const { buildBundleFromStoredResume, getCurrentSetupStateContext } =
    createWorkspaceProfileSetupContextHelpers(ctx);
  const setupReview = createWorkspaceProfileSetupReviewMethods({
    ctx,
    getCurrentSetupStateContext,
  });

  const saves = createProfileSaveMethods(ctx);
  const { methods: settings, commitApplicationDefaultFields } =
    createProfileSettingsMethods(ctx, saves.persistSearchPreferences);
  const { saveSettings } = settings;
  const copilot = createWorkspaceProfileCopilotMethods({
    ctx,
    getCurrentSetupStateContext,
    commitResumeApplicationMode: (resumeApplicationMode) =>
      commitApplicationDefaultFields({ resumeApplicationMode }),
  });

  type AssistantEditMethods = ReturnType<
    typeof createWorkspaceAssistantEditMethods
  >;
  const assistantEdits: {
    applyAssistantProfileOperations: (
      ...args: Parameters<
        AssistantEditMethods["applyAssistantProfileOperations"]
      >
    ) => Promise<AssistantProfileEditResult>;
    undoAssistantProfileChange: (
      ...args: Parameters<AssistantEditMethods["undoAssistantProfileChange"]>
    ) => Promise<AssistantUndoResult>;
    undoAssistantSettingsChange: (
      ...args: Parameters<AssistantEditMethods["undoAssistantSettingsChange"]>
    ) => Promise<AssistantUndoResult>;
  } = createWorkspaceAssistantEditMethods({
    ctx,
    applyAssistantProfilePatchGroup: copilot.applyAssistantProfilePatchGroup,
    commitResumeApplicationMode: (resumeApplicationMode) =>
      commitApplicationDefaultFields({ resumeApplicationMode }),
    saveSettings,
  });

  const lifecycle = createProfileImportLifecycle(ctx, options);
  const {
    setActivityControl,
    runSourceDebug,
    verifySourceInstructions,
    cancelSourceDebug,
    ...sourceDebugStore
  } = createProfileSiteCheckMethods(ctx, options, lifecycle.importStop);
  const readAgain = (): Promise<void> => service.analyzeProfileFromResume();
  const service = {
    runResumeImport: createResumeImportMethod(ctx, lifecycle, readAgain),
    analyzeProfileFromResume: createResumeAnalysisMethod(
      ctx,
      lifecycle,
      buildBundleFromStoredResume,
      readAgain,
    ),
    ...createResumeImportStateMethods(ctx),
    /**
     * Brings guided setup up to date with the latest import: settles an
     * import the app closed during, and lists what still needs review.
     */
    async refreshProfileSetup(): Promise<void> {
      await getCurrentSetupStateContext();
    },

    saveProfileSetupState: saves.methods.saveProfileSetupState,
    applyProfileSetupReviewAction: (
      reviewItemId: string,
      action: ProfileSetupReviewAction,
      actionOptions?: ProfileSetupReviewActionOptions,
    ): Promise<void> =>
      setupReview.applyProfileSetupReviewAction(
        reviewItemId,
        action,
        actionOptions,
      ),

    async applyResumeTimelineRepairAction(
      runId: string,
      proposalId: string,
      action: ResumeTimelineRepairAction,
    ): Promise<void> {
      await persistResumeTimelineRepairAction({
        repository,
        runId,
        proposalId,
        action,
        occurredAt: new Date().toISOString(),
      });
    },

    saveProfile: saves.methods.saveProfile,
    saveProfileAndSearchPreferences:
      saves.methods.saveProfileAndSearchPreferences,
    saveSearchPreferences: saves.methods.saveSearchPreferences,
    ...settings,
    ...createWorkspaceBehaviorMethods(repository),
    setActivityControl,
    applyProfileCopilotPatchGroup: copilot.applyProfileCopilotPatchGroup,
    rejectProfileCopilotPatchGroup: copilot.rejectProfileCopilotPatchGroup,
    undoProfileRevision: copilot.undoProfileRevision,
    applyAssistantProfileOperations:
      assistantEdits.applyAssistantProfileOperations,
    undoAssistantProfileChange: assistantEdits.undoAssistantProfileChange,
    undoAssistantSettingsChange: assistantEdits.undoAssistantSettingsChange,

    runSourceDebug,
    verifySourceInstructions,
    stop: lifecycle.methods.stop,
    cancelSourceDebug,
    // Site check runs and the guidance they saved.
    ...sourceDebugStore,
    /** Reads job postings off a page's text; saves nothing. */
    extractJobsFromPageText(input: {
      pageText: string;
      pageUrl: string;
      pageType: "search_results" | "job_detail";
      maxJobs: number;
      signal?: AbortSignal;
    }): Promise<JobPosting[]> {
      return options.aiClient.extractJobsFromPage({
        pageText: input.pageText,
        pageUrl: input.pageUrl,
        pageType: input.pageType,
        maxJobs: input.maxJobs,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    },
  };
  return service;
}

export type ProfileService = ReturnType<typeof createProfileService>;
