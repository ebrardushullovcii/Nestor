import { expect, test, vi } from "vitest";
import { createSourceDebugServiceHarness } from "../source-debug.test-support";
import {
  createAgentAiClient,
  createAgentBrowserRuntime,
  createSeed,
  createStrongSourceDebugFindingsByPhase,
} from "../profile-service.test-support";

test("persists the replayed source check's guidance without a second model review", async () => {
  const seed = createSeed();
  seed.jobSites = [
    {
      ...seed.jobSites[0]!,
      id: "1",
      startingUrl: "https://careers.example.test/jobs",
      adapterKind: "auto",
      instructionStatus: "missing",
      validatedInstructionId: null,
      draftInstructionId: null,
    },
  ];
  const browserRuntime = createAgentBrowserRuntime(
    [
      {
        source: "target_site",
        sourceJobId: "posting_1",
        discoveryMethod: "catalog_seed",
        canonicalUrl: "https://careers.example.test/jobs/1",
        title: "Frontend Engineer",
        company: "Example",
        location: "Remote",
        workMode: ["remote"],
        applyPath: "external_redirect",
        easyApplyEligible: false,
        postedAt: "2026-11-30T00:00:00.000Z",
        discoveredAt: "2026-12-01T00:00:00.000Z",
        salaryText: null,
        summary: "Build accessible frontend systems.",
        description: "Build accessible frontend systems.",
        keySkills: ["TypeScript"],
      },
    ],
    { debugFindingsByPhase: createStrongSourceDebugFindingsByPhase() },
  );
  const chatWithTools = vi.fn(() =>
    Promise.reject(new Error("Unexpected side-model review")),
  );
  const { service, repository, seeded } = createSourceDebugServiceHarness({
    seed,
    browserRuntime,
    aiClient: { ...createAgentAiClient(), chatWithTools },
  });

  await seeded;
  const run = await service.runSourceDebug("1");
  const artifacts = await repository.listSourceInstructionArtifacts();
  const artifact = artifacts.find(
    (entry) => entry.id === run.instructionArtifactId,
  );
  expect(chatWithTools).not.toHaveBeenCalled();
  expect(artifact).toMatchObject({
    status: "validated",
    verification: { outcome: "passed" },
  });
  expect(artifact?.navigationGuidance).toContain(
    "Navigation note: Start future discovery from the dedicated jobs/listings route rather than the homepage.",
  );
  expect(artifact?.warnings).toEqual([]);
});
