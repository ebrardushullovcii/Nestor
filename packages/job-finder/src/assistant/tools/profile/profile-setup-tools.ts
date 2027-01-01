import { setupReadiness } from "./profile-read-sections";

import { ProfileToolId } from "./profile-operation-schema";

import { ProfileSetupReviewActionSchema } from "@nestor/contracts";

import { z } from "zod";

import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";

export const finishProfileSetupTool = defineTool({
  name: "finish_profile_setup",
  group: "profile",
  description:
    "Finishes guided setup when asked, using saved readiness and required review checks. Reports remaining requirements without changing anything when blocked; never starts a search or application.",
  parameters: json.object({}),
  input: z.object({}).strict(),
  label: () => "Finishing profile setup",
  effect: "local_write",
  async execute(_input, { service, session, ports }) {
    const snapshot = await ports.readPersonalState();
    const setup = setupReadiness(snapshot);
    if (setup.status === "completed") {
      return {
        summary: "Setup is already finished. No search or application started.",
        data: { setup },
      };
    }
    const editor = session.context?.editor;
    if (editor?.editor === "profile" && editor.dirtyFields.length > 0) {
      throw new AssistantToolError(
        "conflict",
        "Save the unsaved profile fields before finishing setup.",
        { unsavedFields: editor.dirtyFields, setup },
      );
    }
    if (!setup.canFinish) {
      const labels: Record<string, string> = {
        identity_contact: "name and one contact method",
        discovery_source: "an enabled job source",
        work_eligibility_answers: setup.missingWorkEligibilityAnswers
          .map((answer) => answer.label)
          .join(" and "),
      };
      const remaining = [
        ...setup.blockers.map((blocker) => labels[blocker.id] ?? blocker.id),
        ...setup.requiredReviewItems.map((item) => item.label),
      ];
      throw new AssistantToolError(
        "missing_information",
        `Setup cannot finish yet. Still needed: ${remaining.join("; ")}. Nothing changed.`,
        { setup },
      );
    }
    session.assertCurrent();
    const now = new Date().toISOString();
    await service.saveProfileSetupState({
      ...snapshot.profileSetupState,
      status: "completed",
      currentStep: "targeting",
      completedAt: snapshot.profileSetupState.completedAt ?? now,
      lastResumedAt: now,
    });
    ports.publishWorkspaceUpdate();
    const savedSetup = setupReadiness(await ports.readPersonalState());
    if (savedSetup.status !== "completed") {
      throw new AssistantToolError(
        "missing_information",
        "Setup still has required details or reviews after refreshing the saved profile.",
        { setup: savedSetup },
      );
    }
    return {
      summary:
        "Setup finished. Ready to find jobs; no search or application started.",
      data: { setup: savedSetup },
    };
  },
});

export const reviewImportSuggestionsTool = defineTool({
  name: "resolve_import_suggestion",
  group: "profile",
  description:
    "Acts on one suggestion left by a resume import (from read_profile section review): confirm keeps the proposed value, dismiss drops it, clear_value empties the field.",
  parameters: json.object(
    {
      reviewItemId: json.string(),
      action: json.enumOf(["confirm", "dismiss", "clear_value"]),
    },
    ["reviewItemId", "action"],
  ),
  input: z.object({
    reviewItemId: ProfileToolId,
    action: ProfileSetupReviewActionSchema,
  }),
  label: () => "Resolving an import suggestion",
  effect: "local_write",
  async execute(input, { service, session, ports }) {
    session.assertCurrent();
    await service.applyProfileSetupReviewAction(
      input.reviewItemId,
      input.action,
    );
    ports.publishWorkspaceUpdate();
    return {
      summary: `Suggestion ${input.action === "confirm" ? "kept" : input.action === "dismiss" ? "dismissed" : "cleared"}.`,
    };
  },
});
