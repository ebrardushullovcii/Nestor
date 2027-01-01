import type {
  EditableSourceInstructionArtifact,
  ProfileSetupReviewActionOptions,
  ProfileSetupState,
  ProfileWorkflowCommand,
  ResumeTimelineRepairAction,
} from "@nestor/contracts";
import type { RunProfileWorkflow } from "./use-profile-workflow-runner";

const REVIEW_ACTION_MESSAGES = {
  confirm: "Imported suggestion confirmed.",
  dismiss: "Review item dismissed for now.",
  clear_value: "Current value cleared and the review item was resolved.",
} as const;

export function buildProfileWorkflowActions(run: RunProfileWorkflow) {
  const command = (input: ProfileWorkflowCommand) => () =>
    window.nestor.profileWorkflow.run(input);

  return {
    applyReviewAction: (
      reviewItemId: string,
      action: "confirm" | "dismiss" | "clear_value",
      actionOptions?: ProfileSetupReviewActionOptions,
    ) =>
      run(
        `review:${reviewItemId}`,
        command({
          type: "apply_review_action",
          input: {
            reviewItemId,
            action,
            ...(actionOptions ? { options: actionOptions } : {}),
          },
        }),
        {
          action: "update this suggestion",
          done: () =>
            action === "confirm" && actionOptions?.selectedConflictChoiceId
              ? "Imported comparison choice confirmed."
              : REVIEW_ACTION_MESSAGES[action],
        },
      ),
    applyTimelineRepair: async (
      runId: string,
      proposalId: string,
      action: ResumeTimelineRepairAction,
    ) => {
      await run(
        "setup",
        command({
          type: "apply_timeline_repair",
          input: { runId, proposalId, action },
        }),
        { action: "update your work history dates" },
      );
    },
    saveSetupState: (setupState: ProfileSetupState) =>
      run("setup", command({ type: "save_setup_state", state: setupState }), {
        action: "save your setup progress",
      }),
    saveSiteInstructions: (
      targetId: string,
      artifact: EditableSourceInstructionArtifact,
    ) =>
      run(
        `instruction:${targetId}`,
        command({
          type: "save_site_instructions",
          input: { targetId, artifact },
        }),
        { action: "save this guidance", done: () => "Saved guidance updated." },
      ),
  };
}
