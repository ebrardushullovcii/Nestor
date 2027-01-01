import type { ProfileCopilotDependencies } from "./profile-copilot-dependencies";
import type { ProfileCopilotPatchGroup } from "@nestor/contracts";
import {
  type AppliedProfilePatchGroup,
  commitProfileCopilotPatchGroup,
  findUniqueProfileCopilotPatchGroup,
} from "./profile-copilot-patch-commit";
import { undoProfileRevision } from "./profile-revision-undo";

export function createWorkspaceProfileCopilotMethods(
  input: ProfileCopilotDependencies,
) {
  const { ctx, commitResumeApplicationMode, getCurrentSetupStateContext } =
    input;
  const dependencies = {
    ctx,
    commitResumeApplicationMode,
    getCurrentSetupStateContext,
  };

  /**
   * Commits a patch group written by the assistant sidebar (ADR 0037). No
   * chat message is stored here; the revision is attributed to the sidebar
   * message and the before and after states come back for the undo receipt.
   */
  function applyAssistantProfilePatchGroup(
    patchGroup: ProfileCopilotPatchGroup,
    attribution: { messageId: string | null; reason: string },
  ): Promise<AppliedProfilePatchGroup> {
    return commitProfileCopilotPatchGroup(dependencies, patchGroup.id, {
      patchGroup,
      messageId: attribution.messageId,
      reason: attribution.reason,
    });
  }

  async function applyProfileCopilotPatchGroup(patchGroupId: string) {
    await commitProfileCopilotPatchGroup(dependencies, patchGroupId);
  }

  async function rejectProfileCopilotPatchGroup(patchGroupId: string) {
    const messages = await ctx.repository.listProfileCopilotMessages();
    const match = findUniqueProfileCopilotPatchGroup(messages, patchGroupId);

    if (!match) {
      throw new Error(`Unknown profile copilot patch group '${patchGroupId}'.`);
    }

    // The flag flip resolves against transaction-current persisted state, so
    // a sibling group applied or rejected while this call was in flight keeps
    // its status instead of being reverted by a stale whole-message write.
    const didUpdate = await ctx.repository.commitProfileCopilotPatchFlagUpdate({
      patchGroupId,
      applyMode: "rejected",
    });

    if (!didUpdate) {
      throw new Error(`Unknown profile copilot patch group '${patchGroupId}'.`);
    }
  }

  return {
    applyAssistantProfilePatchGroup,
    applyProfileCopilotPatchGroup,
    rejectProfileCopilotPatchGroup,
    undoProfileRevision: (revisionId: string) =>
      undoProfileRevision(dependencies, revisionId),
  };
}
