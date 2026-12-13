import { readPersonalWorkspaceState } from "@nestor/db";
import { ResumeImportRunSchema } from "@nestor/contracts";
import { expect, test } from "vitest";

import {
  createAiClient,
  createProfileServiceHarness,
} from "../profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";
import { createSeed } from "../test-fixtures";
import { toCandidate } from "./resume-import-candidate-utils";

const NOT_A_RESUME =
  "No resume details were found in this file. Choose another file.";

/**
 * Reported on desktop (profile-v25 p19-messy 50-bad-5): a file the model
 * said is not a resume, chosen over a working import, marked the Import
 * step "Not read yet" and hid the working import's open suggestions, on
 * screen and after a restart.
 */
test("a rejected replacement file leaves the working resume's import, and its open suggestions, current", async () => {
  const seed = createSeed();
  const ai = createAiClient();
  const { repository, profileWork, store } = createProfileServiceHarness({
    seed,
    aiClient: {
      ...ai,
      getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: (input) =>
        Promise.resolve({
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: "Scripted model",
          candidates: [],
          notes: ["This is a grocery list, not a resume."],
        }),
    },
  });
  const working = await repository.getProfile();
  const workingBundle = createTestBundle({
    fullText: working.baseResume.textContent ?? "Alex Vanguard",
  });
  const workingRun = ResumeImportRunSchema.parse({
    id: "working_import",
    sourceResumeId: working.baseResume.id,
    sourceResumeFileName: working.baseResume.fileName,
    status: "review_ready",
    startedAt: "2026-12-13T09:00:00.000Z",
  });
  const suggestion = toCandidate(
    workingBundle,
    workingRun.id,
    "model_experience",
    "2026-12-13T09:00:01.000Z",
    createStageCandidate({
      target: { section: "answer_bank", key: "record", recordId: null },
      label: "Answer bank",
      value: {
        question: "What is your core data stack?",
        answer: "Python, SQL, dbt",
      },
      recommendation: "needs_review",
    }),
    0,
  );
  expect(suggestion.resolution).toBe("needs_review");
  await repository.replaceResumeImportRunArtifacts({
    run: workingRun,
    documentBundles: [{ ...workingBundle, runId: workingRun.id }],
    fieldCandidates: [suggestion],
  });

  const notes = createTestBundle({
    fullText: "Weekly Grocery List\n- Oat milk\n- Sourdough bread",
  });
  await expect(
    profileWork.runResumeImport({
      baseResume: {
        ...working.baseResume,
        id: "grocery_notes",
        fileName: "grocery-notes.pdf",
        textContent: notes.fullText,
      },
      documentBundle: notes,
    }),
  ).rejects.toThrow(NOT_A_RESUME);

  // The attempt is on record as the newest run…
  expect(await repository.getLatestResumeImportRun()).toMatchObject({
    sourceResumeId: "grocery_notes",
    failureKind: "invalid_document",
  });
  // …but the profile, setup and the desktop read stay on the working import,
  // now and on the next launch's first read.
  expect((await repository.getProfile()).baseResume).toEqual(
    working.baseResume,
  );
  for (let read = 0; read < 2; read += 1) {
    await profileWork.refreshProfileSetup();
    const personal = readPersonalWorkspaceState(store);
    expect(personal.latestResumeImportRun).toMatchObject({
      id: "working_import",
      status: "review_ready",
    });
    expect(
      personal.latestResumeImportReviewCandidates.map(
        (candidate) => candidate.id,
      ),
    ).toEqual([suggestion.id]);
    expect(personal.profile.baseResume.extractionStatus).toBe("ready");
  }
});

test("a rejected first file stays the latest import, so setup still says why", async () => {
  const seed = createSeed();
  const ai = createAiClient();
  const { repository, profileWork, store } = createProfileServiceHarness({
    seed: {
      ...seed,
      profile: {
        ...seed.profile,
        baseResume: {
          ...seed.profile.baseResume,
          storagePath: null,
          textContent: null,
          textUpdatedAt: null,
          extractionStatus: "not_started",
        },
      },
    },
    aiClient: {
      ...ai,
      getStatus: () => ({ ...ai.getStatus(), kind: "openai_compatible" }),
      extractResumeImportStage: (input) =>
        Promise.resolve({
          stage: input.stage,
          analysisProviderKind: "openai_compatible",
          analysisProviderLabel: "Scripted model",
          candidates: [],
          notes: [],
        }),
    },
  });
  const notes = createTestBundle({ fullText: "Weekly Grocery List" });
  const before = await repository.getProfile();
  await expect(
    profileWork.runResumeImport({
      baseResume: {
        ...before.baseResume,
        id: "grocery_notes",
        fileName: "grocery-notes.pdf",
        textContent: notes.fullText,
      },
      documentBundle: notes,
    }),
  ).rejects.toThrow(NOT_A_RESUME);
  await profileWork.refreshProfileSetup();
  expect(readPersonalWorkspaceState(store).latestResumeImportRun).toMatchObject(
    {
      sourceResumeId: "grocery_notes",
      failureKind: "invalid_document",
      errorMessage: NOT_A_RESUME,
    },
  );
});
