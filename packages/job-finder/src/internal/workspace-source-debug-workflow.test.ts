import { AI_ACCESS_MESSAGES } from "@nestor/ai-providers";
import { DiscoveryRunResultSchema } from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import { createSourceDebugServiceHarness } from "../source-debug.test-support";
import { describeSourceCheckStop } from "./workspace-source-debug-workflow";
import {
  createAgentAiClient,
  createAgentBrowserRuntime,
  createSeed,
  createStrongSourceDebugFindingsByPhase,
} from "../profile-service.test-support";

test.each([
  {
    reason: "out of credit",
    warning: AI_ACCESS_MESSAGES.funding,
    mode: "runtime_failed",
  },
  {
    reason: "provider authentication",
    warning: AI_ACCESS_MESSAGES.authentication,
    mode: "runtime_failed",
  },
  {
    reason: "provider permissions",
    warning: AI_ACCESS_MESSAGES.permission,
    mode: "stalled",
  },
  {
    reason: "AI transport",
    warning:
      "Agent discovery failed: The AI connection closed before a response. Retry the site check.",
    mode: "runtime_failed",
  },
] as const)(
  "surfaces $reason directly when replay cannot run",
  async ({ warning, mode }) => {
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
            if (options.taskPacket?.phase !== "replay_verification")
              return result;
            return DiscoveryRunResultSchema.parse({
              ...result,
              warning,
              agentMetadata:
                mode === "stalled"
                  ? { ...result.agentMetadata, phaseCompletionMode: mode }
                  : null,
            });
          },
        },
        aiClient: createAgentAiClient(),
      });
    await seeded;

    const run = await service.runSourceDebug("1");

    expect(run).toMatchObject({ state: "failed", finalSummary: warning });
    expect(jobSites.get(1)).toMatchObject({
      health: "failed",
      staleReason: warning,
    });
    expect(await repository.listSourceDebugAttempts()).toContainEqual(
      expect.objectContaining({
        runId: run.id,
        phase: "replay_verification",
        completionMode: mode,
        resultSummary: warning,
        blockerSummary: warning,
      }),
    );
  },
);

test.each([
  {
    outcome: "succeeded",
    warning: null,
    instructionStatus: "validated",
    verificationOutcome: "passed",
  },
  {
    outcome: "partial",
    warning:
      "The replay reached a job card, but some listings were unavailable.",
    instructionStatus: "draft",
    verificationOutcome: "failed",
  },
])(
  "saves guidance and keeps the site healthy after a $outcome replay with cards",
  async ({ outcome, warning, instructionStatus, verificationOutcome }) => {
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
    const { service, repository, jobSites, seeded } =
      createSourceDebugServiceHarness({
        seed,
        browserRuntime: {
          ...browserRuntime,
          async runAgentDiscovery(source, options) {
            const result = await browserRuntime.runAgentDiscovery!(
              source,
              options,
            );
            return options.taskPacket?.phase === "replay_verification"
              ? { ...result, warning }
              : result;
          },
        },
        aiClient: { ...createAgentAiClient(), chatWithTools },
      });

    await seeded;
    jobSites.record(1, { health: "healthy" });
    const run = await service.runSourceDebug("1");
    expect(await repository.listSourceDebugAttempts()).toContainEqual(
      expect.objectContaining({
        runId: run.id,
        phase: "replay_verification",
        outcome,
      }),
    );
    expect(jobSites.get(1)?.health).toBe("healthy");
    const artifacts = await repository.listSourceInstructionArtifacts();
    const artifact = artifacts.find(
      (entry) => entry.id === run.instructionArtifactId,
    );
    expect(chatWithTools).not.toHaveBeenCalled();
    expect(artifact).toMatchObject({
      status: instructionStatus,
      verification: { outcome: verificationOutcome },
    });
    expect(artifact?.navigationGuidance).toContain(
      "Navigation note: Start future discovery from the dedicated jobs/listings route rather than the homepage.",
    );
    expect(artifact?.warnings).toEqual([]);
  },
);

test.each([
  {
    label: "idle runtime abort",
    completionMode: "stalled",
    incomplete: true,
    warning:
      "Stopped early after reading 0 listings from this site. The connection went idle.",
  },
  {
    label: "incomplete structured finish",
    completionMode: "structured_finish",
    incomplete: true,
    warning: null,
  },
  {
    label: "complete warning-free structured finish",
    completionMode: "structured_finish",
    incomplete: false,
    warning: null,
  },
  {
    label: "structured finish with a warning",
    completionMode: "structured_finish",
    incomplete: false,
    warning: "The replay could not load any job cards.",
  },
])(
  "records the missing posting samples after $label and preserves the replay evidence",
  async ({ completionMode, incomplete, warning }) => {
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
                incomplete,
                phaseCompletionMode: completionMode,
                debugFindings: {
                  summary:
                    "Reached the listings and opened a posting detail page.",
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

    const diagnostic =
      "Replay recorded no posting samples." +
      (warning
        ? ` ${warning}`
        : incomplete
          ? " Source check ended before it could verify the site."
          : "");
    const replayAttempt = (await repository.listSourceDebugAttempts()).find(
      (attempt) =>
        attempt.runId === run.id && attempt.phase === "replay_verification",
    );
    expect(replayAttempt).toMatchObject({
      runId: run.id,
      phase: "replay_verification",
      outcome: "exhausted_no_progress",
      resultSummary: diagnostic,
    });
    expect(replayAttempt?.confirmedFacts).toContain(
      "Reached the listings and opened a posting detail page.",
    );
    expect(run).toMatchObject({ state: "failed", finalSummary: diagnostic });
    expect(jobSites.get(1)).toMatchObject({
      health: "failed",
      instructionStatus: "draft",
      staleReason: diagnostic,
    });
    const artifact = (await repository.listSourceInstructionArtifacts()).find(
      (candidate) => candidate.id === run.instructionArtifactId,
    );
    expect(artifact?.verification).toMatchObject({
      outcome: "failed",
      reason: diagnostic,
      proofSummary: diagnostic,
    });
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

test("a stalled replay identifies the last page reached even if it recorded no samples", () => {
  const detailUrl = "https://careers.example.test/jobs/1";
  const summary = describeSourceCheckStop({
    mode: "stalled",
    phase: "replay_verification",
    startingUrl: "https://careers.example.test/jobs",
    lastUrl: detailUrl,
    jobsFound: 0,
    agentReason: "The detail page stopped loading.",
  });
  expect(summary).toContain(detailUrl);
  expect(summary).toContain("The detail page stopped loading.");
  expect(summary).not.toContain("did not reach a job list");
});
