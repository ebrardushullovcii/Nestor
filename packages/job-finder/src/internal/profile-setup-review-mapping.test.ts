import { describe, expect, test } from "vitest";
import {
  ResumeImportFieldCandidateSchema,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";
import { toReviewDraft } from "./profile-setup-review-mapping";

const bundle = createTestBundle({ fullText: "Jordan Example\nRemote" });

type Section = ResumeImportFieldCandidate["target"]["section"];
type Value = ResumeImportFieldCandidate["value"];

function candidate(
  section: ResumeImportFieldCandidate["target"]["section"],
  key: string,
  value: ResumeImportFieldCandidate["value"],
) {
  return ResumeImportFieldCandidateSchema.parse({
    ...createStageCandidate({
      target: { section, key, recordId: null },
      label: key,
      value,
      sourceBlockIds: [bundle.blocks[0]!.id],
    }),
    id: `${section}_${key}`,
    runId: "mapping",
    sourceKind: "model_background",
    resolution: "needs_review",
    createdAt: "2026-12-18T10:00:00.000Z",
  });
}

describe("setup review drafts from resume suggestions", () => {
  test.each<[Section, string, Value]>([
    ["search_preferences", "employmentTypes", null],
    ["location", "currentRegion", null],
    ["search_preferences", "workModes", []],
    ["contact", "secondaryEmail", "  "],
  ])(
    "has no card for an empty %s.%s suggestion",
    (section, key, value) => {
      expect(toReviewDraft(candidate(section, key, value), bundle)).toBeNull();
    },
  );

  test("explains a search suggestion in plain words", () => {
    const draft = toReviewDraft(
      candidate("search_preferences", "workModes", ["remote"]),
      bundle,
    );
    expect(draft?.proposedValue).toBe("remote");
    expect(draft?.reason).toBe(
      "Found in your resume — check if you want to use this for job searches.",
    );
  });

  test.each<[Section, string, Value]>([
    ["identity", "middleName", "Ann"],
    ["contact", "backupPhone", "+1 555 0100"],
    ["location", "currentCity", "Lisbon"],
    ["skill", "skills", ["TypeScript"]],
  ])("explains a %s suggestion in plain words", (section, key, value) => {
    expect(toReviewDraft(candidate(section, key, value), bundle)?.reason).toBe(
      "Found in your resume — confirm if this matches your profile.",
    );
  });
});
