import * as C from "@nestor/contracts";
import {
  action,
  desktopAction,
  type JobFinderActionContext,
  type RegisteredJobFinderAction,
} from "./action-registration";
import { PROFILE_ACTIONS } from "./profile-action-registry";

const empty = C.JobFinderEmptyActionInputSchema;

/**
 * A user action has one input contract, safety class and executor. Desktop
 * routes and assistant tools call these executors. Existing conversational
 * tools are retained where they add grants, Undo or multi-job orchestration;
 * `assistantTool` binds them instead of exposing a second, weaker path.
 */
export const JOB_FINDER_ACTIONS = {
  "get-home-summary": desktopAction(
    "get-home-summary",
    C.HomeSummaryInputSchema,
    {
      group: "workspace",
      safety: "read",
      description:
        "Read the Home dashboard: totals, Shortlisted status/retry counts, dated sent/replies chart, weekly changes, response rate, interviews and reminders. Pass UTC offset in minutes.",
    },
    { name: "get_home_summary" },
  ),
  "get-activity": desktopAction(
    "get-activity",
    empty,
    {
      group: "workspace",
      safety: "read",
      description:
        "Read the complete Activity feed, including running work, progress and finished or failed tasks. Does not clear or change activity.",
    },
    { name: "get_activity" },
  ),
  "get-application-authority-readiness": desktopAction(
    "get-application-authority-readiness",
    C.GetApplicationAuthorityReadinessInputSchema,
    {
      group: "applications",
      safety: "read",
      description: "Read what the saved sending policy currently allows.",
    },
  ),
  "list-application-authority-envelopes": desktopAction(
    "list-application-authority-envelopes",
    C.ListApplicationAuthorityEnvelopesInputSchema,
    {
      group: "applications",
      safety: "read",
      description: "List saved application permission envelopes.",
    },
  ),
  "get-application-authority-envelope": desktopAction(
    "get-application-authority-envelope",
    C.GetApplicationAuthorityEnvelopeInputSchema,
    {
      group: "applications",
      safety: "read",
      description: "Read an exact application permission envelope.",
    },
  ),
  "approve-current-application-answers": desktopAction(
    "approve-current-application-answers",
    C.ApproveCurrentApplicationAnswersInputSchema,
    {
      group: "applications",
      safety: "confirm",
      description:
        "Confirm the person's current saved application answers at their exact profile revision.",
    },
  ),
  "create-application-authority-envelope": desktopAction(
    "create-application-authority-envelope",
    C.CreateApplicationAuthorityEnvelopeInputSchema,
    {
      group: "applications",
      safety: "confirm",
      description:
        "Create a scoped application permission under the existing authority editor's rules.",
    },
  ),
  "update-application-authority-envelope": desktopAction(
    "update-application-authority-envelope",
    C.UpdateApplicationAuthorityEnvelopeInputSchema,
    {
      group: "applications",
      safety: "confirm",
      description:
        "Update an exact application permission revision under the existing authority editor's rules.",
    },
  ),
  "revoke-application-authority-envelope": desktopAction(
    "revoke-application-authority-envelope",
    C.RevokeApplicationAuthorityEnvelopeInputSchema,
    {
      group: "applications",
      safety: "confirm",
      description: "Revoke a saved application permission.",
    },
  ),
  "resolve-submission-outcome": desktopAction(
    "resolve-submission-outcome",
    C.ResolveSubmissionOutcomeInputSchema,
    {
      group: "applications",
      safety: "confirm",
      description:
        "Record a send outcome only after the person checks the employer's site; does not send or retry.",
    },
  ),
  "get-startup-reset-recovery": desktopAction(
    "get-startup-reset-recovery",
    empty,
    {
      group: "settings",
      safety: "read",
      description: "Read reset recovery status.",
    },
  ),
  zoom: desktopAction("zoom", C.JobFinderZoomInputSchema, {
    group: "settings",
    safety: "local",
    description:
      "Make text larger, smaller or restore actual size using the View menu's zoom command.",
  }),
  "run-source-debug": action(
    C.JobFinderSourceDebugActionInputSchema,
    {
      group: "jobs",
      safety: "local",
      description: "Check how to read a job source.",
    },
    (i, c) => c.service.runSourceDebug(i.targetId),
    { name: "check_source", custom: true },
  ),

  "reset-workspace": desktopAction("reset-workspace", empty, {
    group: "settings",
    safety: "confirm",
    description:
      "Delete the local profile, jobs, resumes, application history, chats and browser session. This cannot be undone.",
  }),
  "export-diagnostics": desktopAction("export-diagnostics", empty, {
    group: "files",
    safety: "local",
    description: "Save diagnostics to a file.",
  }),
  "reset-browser": desktopAction("reset-browser", empty, {
    group: "settings",
    safety: "confirm",
    description:
      "Close and reset the Job Finder browser session; kept forms may need reopening.",
  }),
  "write-clipboard-text": desktopAction(
    "write-clipboard-text",
    C.WriteClipboardTextInputSchema,
    {
      group: "workspace",
      safety: "local",
      description: "Copy text to the clipboard.",
    },
  ),
  "browser-list-import-sources": desktopAction(
    "browser-list-import-sources",
    empty,
    {
      group: "browser",
      safety: "read",
      description:
        "List the browsers and profiles on this device that cookies can be imported from, and whether each can be read here.",
    },
  ),
  "browser-import-signins": desktopAction(
    "browser-import-signins",
    C.ImportBrowserSignInsInputSchema,
    {
      group: "browser",
      safety: "local",
      description:
        "When the person asks, copy cookies from a browser profile on this device into the Job Finder browser. Google sign-ins never come over. Running browser work keeps going.",
    },
  ),
  "reveal-saved-file": desktopAction(
    "reveal-saved-file",
    C.RevealSavedFileInputSchema,
    {
      group: "files",
      safety: "local",
      description: "Reveal an exported file in the file manager.",
    },
  ),
  "candidate-assets:import": desktopAction(
    "candidate-assets:import",
    C.CandidateAssetImportInputSchema,
    {
      group: "files",
      safety: "local",
      description:
        "Import a file into the library; opens the native chooser for the person to select the file.",
    },
  ),
  "candidate-assets:open": desktopAction(
    "candidate-assets:open",
    C.CandidateAssetOpenInputSchema,
    {
      group: "files",
      safety: "local",
      description: "Open a read-only copy of a saved file.",
    },
  ),
  "candidate-assets:list": desktopAction(
    "candidate-assets:list",
    C.CandidateAssetListInputSchema,
    {
      group: "files",
      safety: "read",
      description:
        "List files, optionally including deleted files that can be restored.",
    },
  ),
  "candidate-assets:delete": desktopAction(
    "candidate-assets:delete",
    C.CandidateAssetDeleteInputSchema,
    {
      group: "files",
      safety: "confirm",
      description: "Delete a library file; it remains restorable.",
    },
  ),
  "candidate-assets:restore": desktopAction(
    "candidate-assets:restore",
    C.CandidateAssetRestoreInputSchema,
    {
      group: "files",
      safety: "local",
      description:
        "Restore a deleted library file and continue applications waiting for it.",
    },
  ),
  ...PROFILE_ACTIONS,
  "save-settings": action(
    C.JobFinderSettingsSchema,
    {
      group: "settings",
      safety: "confirm",
      description: "Replace all saved settings.",
    },
    (i, c) => c.service.saveSettings(i),
    { name: "update_apply_settings", custom: true },
  ),
  "update-application-defaults": action(
    C.UpdateApplicationDefaultsInputSchema,
    {
      group: "settings",
      safety: "confirm",
      description: "Change apply mode and resume defaults.",
    },
    (i, c) => c.service.updateApplicationDefaults(i),
    { name: "update_apply_settings", custom: true },
  ),
  "update-workspace-behavior": action(
    C.UpdateWorkspaceBehaviorInputSchema,
    {
      group: "settings",
      safety: "local",
      description: "Change session and workspace behavior.",
    },
    (i, c) => c.service.updateWorkspaceBehavior(i),
    { name: "update_workspace_behavior", custom: true },
  ),
  "update-ai-behavior": action(
    C.UpdateAiBehaviorInputSchema,
    {
      group: "settings",
      safety: "local",
      description: "Change AI behavior and the default resume approach.",
    },
    (i, c) => c.service.updateAiBehavior(i),
    { name: "update_ai_behavior", custom: true },
  ),
  "update-appearance-theme": action(
    C.JobFinderThemeActionInputSchema,
    {
      group: "settings",
      safety: "local",
      description: "Change the appearance theme.",
    },
    (i, c) => c.service.updateAppearanceTheme(i.appearanceTheme),
    { name: "set_appearance", custom: true },
  ),
  "set-activity-control": action(
    C.SetJobFinderActivityControlInputSchema,
    {
      group: "settings",
      safety: "local",
      description: "Pause or continue background work.",
    },
    (i, c) => c.service.setActivityControl(i),
    { name: "pause_activity", custom: true },
  ),
  "cancel-source-debug": action(
    C.JobFinderSourceDebugRunQuerySchema,
    { group: "jobs", safety: "local", description: "Stop a source check." },
    (i, c) => c.service.cancelSourceDebug(i.runId),
  ),
  "get-source-debug-run": action(
    C.JobFinderSourceDebugRunQuerySchema,
    {
      group: "jobs",
      safety: "read",
      description: "Read a source check's status.",
    },
    (i, c) => c.service.getSourceDebugRun(i.runId),
  ),
  "get-source-debug-run-details": action(
    C.JobFinderSourceDebugRunQuerySchema,
    {
      group: "jobs",
      safety: "read",
      description: "Read a source check's findings and learned instructions.",
    },
    (i, c) => c.service.getSourceDebugRunDetails(i.runId),
  ),
  "list-source-debug-runs": action(
    C.JobFinderSourceDebugActionInputSchema,
    { group: "jobs", safety: "read", description: "List checks of a source." },
    (i, c) => c.service.listSourceDebugRuns(i.targetId),
  ),
  "save-source-instruction-artifact": action(
    C.JobFinderSaveSourceInstructionInputSchema,
    {
      group: "jobs",
      safety: "local",
      description: "Edit a source's saved reading instructions.",
    },
    (i, c) => c.service.saveSourceInstructionArtifact(i.targetId, i.artifact),
  ),
  "accept-source-instruction-draft": action(
    C.JobFinderSourceInstructionActionInputSchema,
    {
      group: "jobs",
      safety: "local",
      description: "Accept learned instructions for a source.",
    },
    (i, c) =>
      c.service.acceptSourceInstructionDraft(i.targetId, i.instructionId),
  ),
  "verify-source-instructions": action(
    C.JobFinderSourceInstructionActionInputSchema,
    {
      group: "jobs",
      safety: "local",
      description: "Verify a source's reading instructions.",
    },
    (i, c) => c.service.verifySourceInstructions(i.targetId, i.instructionId),
  ),
} as const satisfies Record<string, RegisteredJobFinderAction>;

export type JobFinderActionId = keyof typeof JOB_FINDER_ACTIONS;

export function executeJobFinderAction<N extends JobFinderActionId>(
  name: N,
  input: unknown,
  context: JobFinderActionContext,
): ReturnType<(typeof JOB_FINDER_ACTIONS)[N]["run"]> {
  return JOB_FINDER_ACTIONS[name].run(input, context) as ReturnType<
    (typeof JOB_FINDER_ACTIONS)[N]["run"]
  >;
}

export function jobFinderActionToolName(id: string): string {
  return `action_${id.replaceAll(/[:-]/gu, "_")}`;
}
