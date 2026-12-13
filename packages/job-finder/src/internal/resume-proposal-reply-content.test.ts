import { describe, expect, test } from "vitest";
import { buildResumeProposalReplyContent } from "./resume-workspace-helpers";

describe("buildResumeProposalReplyContent", () => {
  test("a whole-draft blocker is named as the draft's, not blamed on the new wording", () => {
    const content = buildResumeProposalReplyContent({
      changeCount: 1,
      approvalBlockers: [
        {
          patchId: null,
          sectionId: null,
          entryId: null,
          bulletId: null,
          flaggedText: null,
          message:
            "This preview-derived resume contains untraceable candidate content and needs factual review before approval.",
        },
      ],
    });

    expect(content).toContain("the resume as a whole");
    expect(content).not.toMatch(/approve|approval/i);
  });

  test("a blocker on the proposed wording still says so", () => {
    const content = buildResumeProposalReplyContent({
      changeCount: 2,
      approvalBlockers: [
        {
          patchId: "patch_1",
          sectionId: "section_summary",
          entryId: null,
          bulletId: null,
          flaggedText: "Led 40 engineers",
          message: "Your saved evidence does not back this generated claim.",
        },
      ],
    });

    expect(content).toContain("no saved evidence for “Led 40 engineers”");
    expect(content).not.toMatch(/approve|approval|confirm/i);
  });

  test("a stretch is context and the model’s note stays", () => {
    const content = buildResumeProposalReplyContent({
      changeCount: 1,
      assistantNote: "GraphQL comes from the posting, not your profile.",
      approvalBlockers: [
        {
          patchId: "patch_1",
          sectionId: "section_skills",
          entryId: null,
          bulletId: "skill_graphql",
          flaggedText: "GraphQL",
          message: "This wording stretches past your saved evidence.",
          kind: "needs_confirmation",
        },
      ],
    });

    expect(content).not.toMatch(/approve|approval|confirm/i);
    expect(content).toContain(
      "GraphQL comes from the posting, not your profile.",
    );
  });
});
