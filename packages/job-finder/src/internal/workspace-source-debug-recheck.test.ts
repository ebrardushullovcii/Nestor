import { expect, test, vi } from "vitest";

import { createSourceDebugServiceHarness } from "../source-debug.test-support";
import {
  createAgentBrowserRuntime,
  createSeed,
  createStrongSourceDebugFindingsByPhase,
} from "../profile-service.test-support";

function createHarness() {
  const seed = createSeed();
  const runtime = createAgentBrowserRuntime(seed.savedJobs, {
    debugFindingsByPhase: createStrongSourceDebugFindingsByPhase(),
  });
  const original = runtime.runAgentDiscovery!.bind(runtime);
  const discover = vi.fn(original);
  const browserRuntime = { ...runtime, runAgentDiscovery: discover };
  const harness = createSourceDebugServiceHarness({ seed, browserRuntime });
  return { ...harness, browserRuntime, discover, original };
}

test("a failed site lookup releases the check for the next request", async () => {
  const { service, jobSites, seeded } = createHarness();
  await seeded;
  vi.spyOn(jobSites, "get").mockImplementationOnce(() => {
    throw new Error("Site lookup failed");
  });
  await expect(service.runSourceDebug("1")).rejects.toThrow(
    "Site lookup failed",
  );
  expect((await service.runSourceDebug("1")).state).toBe("completed");
});

test("Stop cancels a pending browser setup and ignores its late result", async () => {
  const {
    service,
    repository,
    jobSites,
    browserRuntime,
    discover,
    original,
    seeded,
  } = createHarness();
  await seeded;
  const openSession = vi.spyOn(browserRuntime, "openSession");
  let releaseSetup!: () => void;
  const setup = new Promise<void>((resolve) => {
    releaseSetup = resolve;
  });
  discover.mockImplementationOnce(async (source, options) => {
    await setup;
    return original(source, options);
  });

  const checking = service.runSourceDebug("1");
  await vi.waitFor(() => expect(discover).toHaveBeenCalledOnce());
  const options = discover.mock.calls[0]![1];
  const runId = jobSites.get(1)!.lastDebugRunId!;
  try {
    expect(options.signal?.aborted).toBe(false);
    await service.cancelSourceDebug(runId);
    expect(options.signal?.aborted).toBe(true);
    expect(await checking).toMatchObject({
      state: "cancelled",
      instructionArtifactId: null,
    });
  } finally {
    releaseSetup();
  }
  await expect(discover.mock.results[0]?.value).rejects.toThrow("Aborted");
  expect(openSession).not.toHaveBeenCalled();
  expect(await repository.listSourceDebugAttempts()).toEqual([]);
  expect(await repository.listSourceInstructionArtifacts()).toEqual([]);
});

test.each([
  "cancel",
  "exception",
  "empty replay",
  "runtime failure",
  "sign-in",
] as const)(
  "a recheck ending in %s keeps the site's verified guidance and publishes no replacement draft",
  async (ending) => {
    const { service, repository, jobSites, discover, original, seeded } =
      createHarness();
    await seeded;
    const first = await service.runSourceDebug("1");
    const site = jobSites.get(1)!;
    const previousArtifacts = await repository.listSourceInstructionArtifacts();
    expect(site.instructionStatus).toBe("validated");
    expect(site.validatedInstructionId).toBe(first.instructionArtifactId);
    const stop = new AbortController();
    const replays = vi.fn();
    discover.mockImplementation(async (source, options) => {
      const result = await original(source, options);
      if (options.taskPacket?.phase !== "replay_verification") return result;
      replays();
      expect(jobSites.get(1)).toMatchObject({
        instructionStatus: "validated",
        validatedInstructionId: site.validatedInstructionId,
        draftInstructionId: null,
        lastVerifiedAt: site.lastVerifiedAt,
      });
      expect(await repository.listSourceInstructionArtifacts()).toEqual(
        previousArtifacts,
      );
      switch (ending) {
        case "cancel":
          stop.abort();
          return result;
        case "exception":
          throw new Error("Replay worker disconnected");
        case "empty replay":
          return { ...result, jobs: [] };
        case "runtime failure":
          return {
            ...result,
            jobs: [],
            warning: "Agent runtime failed",
            agentMetadata: null,
          };
        case "sign-in":
          return {
            ...result,
            jobs: [],
            agentMetadata: {
              ...result.agentMetadata!,
              phaseCompletionMode: "blocked_auth",
            },
          };
      }
    });

    const checking = service.runSourceDebug("1", stop.signal);
    if (ending === "exception")
      await expect(checking).rejects.toThrow("Replay worker disconnected");
    else await checking;
    expect(replays).toHaveBeenCalledOnce();
    const run = await service.getSourceDebugRun(
      jobSites.get(1)!.lastDebugRunId!,
    );
    expect(run).toMatchObject({
      state:
        ending === "cancel"
          ? "cancelled"
          : ending === "sign-in"
            ? "paused_manual"
            : "failed",
      instructionArtifactId: null,
    });
    expect(run.finalSummary).toBeTruthy();
    expect(await repository.listSourceInstructionArtifacts()).toEqual(
      previousArtifacts,
    );
    expect(jobSites.get(1)).toMatchObject({
      validatedInstructionId: site.validatedInstructionId,
      draftInstructionId: null,
      instructionStatus: "validated",
      lastVerifiedAt: site.lastVerifiedAt,
    });
  },
);

test("an interrupted first check discards its learned draft", async () => {
  const { service, repository, jobSites, discover, seeded } = createHarness();
  await seeded;
  const stop = new AbortController();
  const result = await service.runSourceDebug("1", stop.signal, (progress) => {
    if (progress.phase === "replay_verification") stop.abort();
  });
  expect(discover).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    state: "cancelled",
    instructionArtifactId: null,
  });
  expect(await repository.listSourceInstructionArtifacts()).toEqual([]);
  expect(jobSites.get(1)).toMatchObject({
    instructionStatus: "missing",
    draftInstructionId: null,
    validatedInstructionId: null,
  });
});

test("an interrupted learning phase never starts replay", async () => {
  const { service, repository, jobSites, discover, original, seeded } =
    createHarness();
  await seeded;
  discover.mockImplementationOnce(async (source, options) => {
    const result = await original(source, options);
    return {
      ...result,
      agentMetadata: {
        ...result.agentMetadata!,
        phaseCompletionMode: "interrupted",
      },
    };
  });
  const run = await service.runSourceDebug("1");
  expect(run).toMatchObject({
    state: "cancelled",
    instructionArtifactId: null,
  });
  expect(discover).toHaveBeenCalledOnce();
  expect(await repository.listSourceInstructionArtifacts()).toEqual([]);
  expect(jobSites.get(1)).toMatchObject({
    health: "unknown",
    instructionStatus: "missing",
    draftInstructionId: null,
  });
});

test("verifying saved instructions publishes the successor after replay", async () => {
  const { service, repository, jobSites, seeded } = createHarness();
  await seeded;
  const first = await service.runSourceDebug("1");
  const previous = (await repository.listSourceInstructionArtifacts())[0]!;
  const run = await service.verifySourceInstructions("1", previous.id);
  expect(run.state).toBe("completed");
  expect(run.instructionArtifactId).not.toBe(first.instructionArtifactId);
  expect(jobSites.get(1)).toMatchObject({
    validatedInstructionId: run.instructionArtifactId,
    instructionStatus: "validated",
    draftInstructionId: null,
  });
  expect(await repository.listSourceInstructionArtifacts()).toEqual(
    expect.arrayContaining([
      previous,
      expect.objectContaining({
        id: run.instructionArtifactId,
        basedOnRunId: run.id,
        status: "validated",
      }),
    ]),
  );
});
