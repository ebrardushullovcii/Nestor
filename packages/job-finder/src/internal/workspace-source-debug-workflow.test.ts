import { DiscoveryRunResultSchema } from "@nestor/contracts";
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

test.each([
  {
    label: "idle runtime abort",
    completionMode: "stalled",
    warning:
      "Stopped early after reading 0 listings from this site. The connection went idle.",
  },
  {
    label: "incomplete structured finish",
    completionMode: "structured_finish",
    warning: null,
  },
])(
  "marks a formerly healthy site as failed after zero cards and $label",
  async ({ completionMode, warning }) => {
    const seed = createSeed();
    seed.jobSites = [
      {
        ...seed.jobSites[0]!,
        id: "1",
        startingUrl: "https://careers.example.test/jobs",
        adapterKind: "auto",
      },
    ];
    const runtime = createAgentBrowserRuntime([]);
    const { service, repository, jobSites, seeded } =
      createSourceDebugServiceHarness({
        seed,
        browserRuntime: {
          ...runtime,
          async runAgentDiscovery(source, options) {
            const result = await runtime.runAgentDiscovery!(source, options);
            return DiscoveryRunResultSchema.parse({
              ...result,
              warning,
              agentMetadata: {
                ...result.agentMetadata,
                incomplete: true,
                phaseCompletionMode: completionMode,
                debugFindings: {
                  navigationTips: ["Use the Jobs tab to open the listing."],
                },
              },
            });
          },
        },
        aiClient: createAgentAiClient(),
      });
    await seeded;
    jobSites.record(1, { health: "healthy" });
    const run = await service.runSourceDebug("1");

    expect(run.state).toBe("failed");
    expect(jobSites.get(1)).toMatchObject({
      health: "failed",
      instructionStatus: "draft",
      staleReason:
        warning ?? "Source check ended before it could verify the site.",
    });
    const artifact = (await repository.listSourceInstructionArtifacts()).find(
      (candidate) => candidate.id === run.instructionArtifactId,
    );
    expect(artifact?.navigationGuidance).toContain(
      "Navigation note: Use the Jobs tab to open the listing.",
    );
    expect(artifact?.navigationGuidance.join(" ")).not.toContain(
      "Stopped early",
    );
    expect(
      artifact?.intelligence.collection.listingMarkers.join(" "),
    ).not.toContain("Stopped early");
    expect(run.phaseSummaries.at(-1)?.blockerNotes).toContain(
      jobSites.get(1)?.staleReason,
    );
  },
);
