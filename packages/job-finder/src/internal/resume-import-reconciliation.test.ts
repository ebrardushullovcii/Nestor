import { describe, expect, test } from "vitest";
import {
  ResumeImportFieldCandidateSchema,
  type CandidateProfile,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  createFreshStartSeedProfile,
  createSeed,
} from "../profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";
import {
  DUPLICATE_LINK_REASON,
  EMPTY_VALUE_REASON,
  isEmptyCandidateValue,
  reconcileCandidates,
} from "./resume-import-reconciliation";

const seed = createSeed();
const bundle = createTestBundle({
  fullText:
    "Jordan Example\nPortfolio: portfolio.example\nClipVault getclipvault.example",
});
const fresh = (): CandidateProfile => ({
  ...createFreshStartSeedProfile(),
  experiences: [],
  projects: [],
  links: [],
  education: [],
  certifications: [],
  proofBank: [],
  applicationIdentity: {
    ...createFreshStartSeedProfile().applicationIdentity,
    preferredLinkIds: [],
  },
});

function candidate(
  section: ResumeImportFieldCandidate["target"]["section"],
  key: string,
  value: ResumeImportFieldCandidate["value"],
  id: string,
  confidence = 0.95,
) {
  return ResumeImportFieldCandidateSchema.parse({
    ...createStageCandidate({
      target: { section, key, recordId: null },
      label: key,
      value,
      confidence,
      overall: confidence,
      sourceBlockIds: [bundle.blocks[0]!.id],
    }),
    id,
    runId: "reconciliation",
    sourceKind: "model_background",
    resolution: "needs_review",
    createdAt: "2026-12-18T10:00:00.000Z",
  });
}

function reconcile(
  candidates: ResumeImportFieldCandidate[],
  profile: CandidateProfile = fresh(),
) {
  return reconcileCandidates(
    profile,
    seed.searchPreferences,
    candidates,
    bundle,
    { readByModel: true },
  );
}

const byId = (
  resolved: readonly ResumeImportFieldCandidate[],
  id: string,
) => resolved.find((entry) => entry.id === id);

describe("suggestions with nothing in them", () => {
  test.each<[string, unknown]>([
    ["null", null],
    ["an empty string", "  "],
    ["an empty list", []],
    ["a list of blanks", ["", " "]],
    ["a record of blanks", { id: "x", label: "", url: null }],
  ])("treats %s as empty", (_name, value) => {
    expect(isEmptyCandidateValue(value)).toBe(true);
  });

  test.each<[string, unknown]>([
    ["false", false],
    ["zero", 0],
    ["a word", "Remote"],
    ["a list with a value", ["", "Contract"]],
  ])("keeps %s", (_name, value) => {
    expect(isEmptyCandidateValue(value)).toBe(false);
  });

  test("never sends an empty field to review", () => {
    const resolved = reconcile([
      candidate("search_preferences", "employmentTypes", null, "employment"),
      candidate("location", "currentRegion", null, "region"),
      candidate("search_preferences", "workModes", ["remote"], "modes"),
    ]);
    for (const id of ["employment", "region"]) {
      expect(byId(resolved, id)?.resolution).toBe("rejected");
      expect(byId(resolved, id)?.resolutionReason).toBe(EMPTY_VALUE_REASON);
    }
    expect(byId(resolved, "modes")?.resolution).not.toBe("rejected");
  });
});

describe("link suggestions", () => {
  test("keeps one Portfolio link when two readings differ only in scheme, www or end slash", () => {
    const resolved = reconcile([
      candidate(
        "link",
        "record",
        { label: "Portfolio", kind: "portfolio", url: "https://www.portfolio.example/" },
        "link_a",
        0.9,
      ),
      candidate(
        "link",
        "record",
        { label: "Portfolio", kind: "portfolio", url: "portfolio.example" },
        "link_b",
        0.95,
      ),
    ]);
    expect(byId(resolved, "link_a")?.resolutionReason).toBe(
      DUPLICATE_LINK_REASON,
    );
    expect(byId(resolved, "link_b")?.resolution).not.toBe("rejected");
  });

  test("does not clone a project's own URL into an Other link", () => {
    const resolved = reconcile([
      candidate(
        "project",
        "record",
        {
          name: "ClipVault",
          projectType: "Personal project",
          projectUrl: "https://getclipvault.example",
        },
        "project_clip",
      ),
      candidate(
        "link",
        "record",
        { label: "ClipVault", kind: "other", url: "https://getclipvault.example/" },
        "link_clip",
      ),
    ]);
    expect(byId(resolved, "link_clip")?.resolution).toBe("rejected");
    expect(byId(resolved, "link_clip")?.resolutionReason).toBe(
      DUPLICATE_LINK_REASON,
    );
    expect(byId(resolved, "project_clip")?.resolution).not.toBe("rejected");
  });

  test("does not add a link that repeats a saved project's URL", () => {
    const profile: CandidateProfile = {
      ...fresh(),
      projects: [
        {
          id: "project_saved",
          name: "ClipVault",
          projectType: "Personal project",
          summary: null,
          role: null,
          skills: [],
          outcome: null,
          projectUrl: null,
          repositoryUrl: "https://github.com/someone/clipvault",
          caseStudyUrl: null,
        },
      ],
    };
    const resolved = reconcile(
      [
        candidate(
          "link",
          "record",
          { label: "Other", kind: "other", url: "github.com/someone/clipvault/" },
          "link_repo",
        ),
      ],
      profile,
    );
    expect(byId(resolved, "link_repo")?.resolution).toBe("rejected");
  });
});
