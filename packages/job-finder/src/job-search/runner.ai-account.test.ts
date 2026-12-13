import {
  AI_ACCESS_MESSAGES,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  AI_SERVICE_PAUSED_MESSAGE,
  AiProviderNotConfiguredError,
  markAiKeyAsNestors,
  aiAccessBlocks,
  checkAiAccessAgain,
  createOpenAiCompatibleJobFinderAiClient,
  ModelRequestHttpError,
  resetAiAccessForTests,
  type AiAccessBlock,
  type AiAccessStatus,
} from "@nestor/ai-providers";
import { screenCards as screenListingCards } from "@nestor/browser-agent";
import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type FoundJob,
  type JobSearchStatus,
  type ListingCard,
} from "@nestor/contracts";
import {
  createSearchSourcesStore,
  openJobStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, expect, test, vi } from "vitest";

import type { AiAccessWatch } from "../internal/ai-access-watch";
import { createJobCommandRunner } from "../job-commands";
import type { JobSearchEngine } from "./engine";
import { createJobSearchRunner } from "./runner";
import type { JobSearchContext, JobSearchRunner } from "./types";

// A scripted provider: no real service or account is ever called.
const TOP_UP =
  "https://model.example.test/console/account-test/billing?credits=1";
const OUT_OF_CREDIT = `Insufficient balance. Top up at ${TOP_UP}.`;

const stores: JobStore[] = [];
const runners: JobSearchRunner[] = [];
afterEach(() => {
  for (const runner of runners.splice(0)) runner.stop();
  for (const store of stores.splice(0)) store.close();
  resetAiAccessForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function card(sourceId: string, n: number): ListingCard {
  return {
    url: `https://${sourceId}.example/jobs/${n}`,
    title: `Backend Engineer ${n}`,
    text: `Backend Engineer ${n} at Real Employer`,
    cardFingerprint: `${sourceId}:${n}`,
    sourceId,
    sourceLabel: sourceId,
  };
}
function found(row: ListingCard): FoundJob {
  return {
    title: row.title,
    company: "Real Employer",
    location: "Remote, Worldwide",
    workModes: ["remote"],
    url: row.url,
    applyUrl: null,
    sourceId: row.sourceId,
    sourceLabel: row.sourceLabel,
    sourceJobId: row.url,
    postedAt: "2026-11-01T00:00:00Z",
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: "Full-time",
    summary: null,
    description:
      "Full published listing: build production APIs. Requirements: SQL and distributed systems.",
  };
}

function setup(aiAccess?: AiAccessWatch) {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context: JobSearchContext = {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Backend engineer",
      summary: null,
      currentLocation: "United States",
      yearsExperience: 8,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-01T00:00:00Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [
      JobDiscoveryTargetSchema.parse({
        id: "one",
        label: "one",
        startingUrl: "https://one.example/",
      }),
    ],
    sourceInstructionArtifacts: [],
  };
  const engine = {
    collectSource: vi.fn<JobSearchEngine["collectSource"]>(({ target }) =>
      Promise.resolve({
        cards: [1, 2, 3].map((n) => card(target.id, n)),
        pagesRead: 1,
        complete: true,
        notes: [],
      }),
    ),
    screenCards: vi.fn<JobSearchEngine["screenCards"]>(),
    readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
      Promise.resolve({ jobs: cards.map(found), failures: [] }),
    ),
    fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
      Promise.resolve(
        jobs.map((job) => ({
          id: job.id,
          score: 82,
          summary: "Relevant API ownership.",
          reasons: ["Backend experience"],
          gaps: [],
        })),
      ),
    ),
  };
  const createRunner = () => {
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      ...(aiAccess ? { aiAccess } : {}),
    });
    runners.push(runner);
    return runner;
  };
  return { store, runner: createRunner(), engine, createRunner, context };
}

function settledStatus(
  runner: JobSearchRunner,
  done: (status: JobSearchStatus) => boolean,
): Promise<JobSearchStatus> {
  if (done(runner.status())) return Promise.resolve(runner.status());
  return new Promise((resolve) => {
    const off = runner.onStatus((status) => {
      if (done(status)) {
        off();
        resolve(status);
      }
    });
  });
}

test("a search the AI account refuses stops taking cards at the first refusal, keeps its queue and the provider's reason, and continues by itself once calls go through", async () => {
  const { store, runner, engine } = setup();
  let funded = false;
  const request = vi.fn(() =>
    funded
      ? new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '{"keep":{"0":1,"1":1,"2":1}}' },
                finish_reason: "stop",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        )
      : new Response(JSON.stringify({ error: { message: OUT_OF_CREDIT } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
  );
  vi.stubGlobal("fetch", request);
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example.test/v1",
    apiKey: "scripted",
    model: "scripted",
  });
  engine.screenCards.mockImplementation((input) =>
    screenListingCards({
      client: { chatWithTools: client.chatWithTools.bind(client) },
      cards: input.cards,
      signal: input.signal,
      goals: {
        targetRoles: ["Backend Engineer"],
        relatedRoles: [],
        strategy: "wide_net",
      },
      ...(input.onRelated ? { onRelated: input.onRelated } : {}),
    }),
  );

  await runner.start({ postedWithin: "any" });
  const parked = await settledStatus(runner, (status) => !!status.parked);
  // One refused call, then nothing more is leased or read.
  expect(request).toHaveBeenCalledOnce();
  expect(parked.parked).toEqual({
    owner: "person",
    message: AI_ACCESS_MESSAGES.funding,
    providerMessage: OUT_OF_CREDIT,
  });
  // Never done or failed for the refusal, and every card still queued.
  expect(parked.search?.state).toBe("running");
  expect(parked.progress?.failed ?? 0).toBe(0);
  expect(parked.sources.every((source) => source.state !== "failed")).toBe(
    true,
  );
  const searchId = parked.search!.id;
  expect(
    store
      .sql("SELECT count(*) AS n FROM search_listing_queue WHERE search_id = ?")
      .get(searchId),
  ).toEqual({ n: 3 });
  expect(engine.readListings).not.toHaveBeenCalled();
  expect(aiAccessBlocks()).toEqual([
    expect.objectContaining({ reason: "funding", actionUrl: TOP_UP }),
  ]);

  // The person topped up: the waiting search is the check, and continues.
  funded = true;
  expect(checkAiAccessAgain()).toBe(true);
  const done = await settledStatus(
    runner,
    (status) => status.search?.state !== "running",
  );
  expect(done.search?.id).toBe(searchId);
  expect(done.search?.state).toBe("done");
  expect(done.parked ?? null).toBeNull();
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(3);
  expect(aiAccessBlocks()).toEqual([]);
});

test("Stop settles a parked search's rows and keeps its queue until a fresh search replaces it", async () => {
  const { store, runner, engine } = setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Response(JSON.stringify({ error: { message: OUT_OF_CREDIT } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example.test/v1",
    apiKey: "scripted-stop",
    model: "scripted",
  });
  engine.screenCards.mockImplementation((input) =>
    screenListingCards({
      client: { chatWithTools: client.chatWithTools.bind(client) },
      cards: input.cards,
      signal: input.signal,
      goals: {
        targetRoles: ["Backend Engineer"],
        relatedRoles: [],
        strategy: "wide_net",
      },
    }),
  );
  expect(runner.isActive()).toBe(false);
  const started = await runner.start({ postedWithin: "any" });
  await settledStatus(runner, (status) => !!status.parked);
  // A search parked on provider refusal is no longer actively running.
  expect(runner.status().search?.state).toBe("running");
  expect(runner.isActive()).toBe(false);
  runner.stop();
  expect(runner.isActive()).toBe(false);
  expect(runner.status().search?.state).toBe("stopped");
  expect(runner.status().parked ?? null).toBeNull();
  const sources = createSearchSourcesStore(store);
  expect(sources.get(started.id, "one")).toMatchObject({
    state: "stopped",
    phase: null,
    cards: 3,
    failedReads: 0,
  });
  expect(sources.unfinishedIds(started.id)).toEqual(["one"]);
  expect(sources.cardUrls(started.id, "one")).toHaveLength(3);

  const fresh = await runner.start({ postedWithin: "any" });
  expect(fresh.id).not.toBe(started.id);
  await settledStatus(runner, (status) => !!status.parked);
  expect(sources.cardUrls(started.id, "one")).toEqual([]);
  expect(sources.cardUrls(fresh.id, "one")).toHaveLength(3);
});

test.each(["startup", "keep_reading"])(
  "a rejected AI search request keeps its queue and resumes the same search through %s",
  async (resume) => {
    const { store, runner, engine, createRunner } = setup();
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: "Request schema rejected" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      )
      .mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: '{"keep":{"0":1,"1":1,"2":1}}' },
                  finish_reason: "stop",
                },
              ],
            }),
            { headers: { "content-type": "application/json" } },
          ),
        ),
      );
    vi.stubGlobal("fetch", request);
    const client = createOpenAiCompatibleJobFinderAiClient({
      baseUrl: "https://model.example.test/v1",
      apiKey: "scripted",
      model: "scripted",
    });
    engine.screenCards.mockImplementation((input) =>
      screenListingCards({
        client: { chatWithTools: client.chatWithTools.bind(client) },
        cards: input.cards,
        signal: input.signal,
        goals: {
          targetRoles: ["Backend Engineer"],
          relatedRoles: [],
          strategy: "wide_net",
        },
      }),
    );
    const started = await runner.start({ postedWithin: "any" });
    const parked = await settledStatus(runner, (status) => !!status.parked);
    expect(parked.parked).toMatchObject({
      requestRejected: true,
      message: NESTOR_REQUEST_REJECTED_MESSAGE,
    });
    expect(store.searches.get(started.id)).toMatchObject({
      state: "running",
      error: NESTOR_REQUEST_REJECTED_MESSAGE,
    });
    expect(parked.progress?.failed).toBe(0);
    expect(parked.sources).toEqual([
      expect.objectContaining({ sourceId: "one", state: "searching" }),
    ]);
    expect(createSearchSourcesStore(store).unfinishedIds(started.id)).toEqual(
      [],
    );
    expect(request).toHaveBeenCalledOnce();
    expect(engine.readListings).not.toHaveBeenCalled();
    expect(aiAccessBlocks()).toEqual([]);
    expect(checkAiAccessAgain()).toBe(false);

    let continued = runner;
    if (resume === "startup") {
      runner.suspend();
      continued = createRunner();
    } else {
      const runCommand = createJobCommandRunner({
        store,
        search: () => Promise.resolve(runner),
      });
      await expect(runCommand("keep_reading", {})).resolves.toMatchObject({
        search: { id: started.id, state: "running", error: null },
        parked: null,
      });
    }
    const done = await settledStatus(
      continued,
      (status) => status.search?.state === "done",
    );
    expect(done.search).toMatchObject({ id: started.id, error: null });
    expect(store.listJobs({ stage: "found" }).rows).toHaveLength(3);
    expect(request).toHaveBeenCalledTimes(2);
    expect(engine.readListings).toHaveBeenCalledOnce();
  },
);

/** The AI account as a scripted transport leaves it, driven by the test. */
function scriptedAccess() {
  let status: AiAccessStatus = "unknown";
  const changes = new Set<(status: AiAccessStatus) => void>();
  const refusals = new Set<(block: AiAccessBlock) => void>();
  const watch = {
    status: () => status,
    onChange: (listener) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onRefused: (listener) => {
      refusals.add(listener);
      return () => refusals.delete(listener);
    },
    onRecheck: () => () => undefined,
    letCallsThrough: vi.fn(),
  } satisfies AiAccessWatch;
  return {
    watch,
    refuse() {
      status = "blocked";
      for (const listener of refusals)
        listener({
          id: "scripted",
          provider: "https://model.example.test",
          reason: "funding",
          owner: "person",
          message: AI_ACCESS_MESSAGES.funding,
          providerMessage: OUT_OF_CREDIT,
          actionUrl: TOP_UP,
          since: new Date().toISOString(),
        });
    },
    set(next: AiAccessStatus) {
      status = next;
      for (const listener of changes) listener(next);
    },
  };
}

test("fit the account refused keeps its jobs unscored, says why, and scores them once calls go through", async () => {
  const access = scriptedAccess();
  const { store, runner, engine } = setup(access.watch);
  store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2].map((n) => found(card("one", n))),
  });
  engine.fitJobs.mockImplementationOnce(() => {
    access.refuse();
    return Promise.reject(
      new Error("Fit failed", {
        cause: new ModelRequestHttpError(OUT_OF_CREDIT, 402, null),
      }),
    );
  });
  await runner.scoreUnscored().catch(() => undefined);
  expect(store.unscoredJobIds(10)).toHaveLength(2);
  expect(runner.status().fitError).toBe(AI_ACCESS_MESSAGES.funding);

  access.set("available");
  await vi.waitFor(() => expect(store.unscoredJobIds(10)).toHaveLength(0), {
    timeout: 5_000,
  });
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
});

test("a refusal between Fit passes cancels the armed retry until access recovers", async () => {
  vi.useFakeTimers();
  const access = scriptedAccess();
  const { store, runner, engine } = setup(access.watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("one", 1))] });
  engine.fitJobs.mockResolvedValueOnce([]);
  await runner.scoreUnscored();
  const ordinary = vi.spyOn(runner, "scoreUnscored");
  access.refuse();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ordinary).not.toHaveBeenCalled();
  expect(await runner.scoreUnscored()).toBe(0);
  expect(runner.status().fitError).toBe(AI_ACCESS_MESSAGES.funding);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  access.set("available");
  await vi.advanceTimersByTimeAsync(300);
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  expect(store.unscoredJobIds(1)).toEqual([]);
});

test("Retry fit probes a blocked account each time the person asks", async () => {
  vi.useFakeTimers();
  const access = scriptedAccess();
  const { store, runner, engine } = setup(access.watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("saved", 1))] });
  const score = engine.fitJobs.getMockImplementation()!;
  const refuse = () => {
    access.refuse();
    return Promise.reject(new ModelRequestHttpError(OUT_OF_CREDIT, 402, null));
  };
  engine.fitJobs.mockImplementationOnce(refuse).mockImplementationOnce(refuse);
  await runner.scoreUnscored();
  expect(await runner.scoreUnscored(true)).toBe(0);
  expect(access.watch.letCallsThrough).toHaveBeenCalledTimes(1);
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await runner.scoreUnscored()).toBe(0);
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  expect(runner.status().fitError).toBe(AI_ACCESS_MESSAGES.funding);
  expect(store.unscoredJobIds(1)).toHaveLength(1);

  engine.fitJobs.mockImplementationOnce((input) => {
    access.set("available");
    return score(input);
  });
  expect(await runner.scoreUnscored(true)).toBe(1);
  expect(access.watch.letCallsThrough).toHaveBeenCalledTimes(2);
  expect(engine.fitJobs).toHaveBeenCalledTimes(3);
  expect(store.unscoredJobIds(1)).toEqual([]);
  expect(runner.status().fitError).toBeNull();
});

test.each(["fit refusal", "blocked account"])(
  "an unfinished Fit pass waits for recovery after a %s",
  async (failure) => {
    vi.useFakeTimers();
    const access = scriptedAccess();
    const { store, runner, engine } = setup(access.watch);
    store.saveFoundJobs({ searchId: null, jobs: [found(card("one", 1))] });
    engine.fitJobs.mockImplementationOnce(() => {
      if (failure === "fit refusal")
        return Promise.reject(
          new AggregateError([
            new ModelRequestHttpError(OUT_OF_CREDIT, 402, null),
          ]),
        );
      access.set("blocked");
      return Promise.resolve([]);
    });
    await runner.scoreUnscored();
    const ordinary = vi.spyOn(runner, "scoreUnscored");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ordinary).not.toHaveBeenCalled();
    expect(engine.fitJobs).toHaveBeenCalledTimes(1);
    if (failure === "fit refusal")
      expect(runner.status().fitError).toBe(AI_ACCESS_MESSAGES.funding);
    expect(store.unscoredJobIds(1)).toHaveLength(1);
    access.set("available");
    await vi.advanceTimersByTimeAsync(300);
    expect(store.unscoredJobIds(1)).toEqual([]);
  },
);

test("failed Fit passes back off up to five minutes and reset on progress and explicit retry", async () => {
  vi.useFakeTimers();
  const { store, runner, engine } = setup(scriptedAccess().watch);
  store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2].map((n) => found(card("one", n))),
  });
  const score = engine.fitJobs.getMockImplementation()!;
  engine.fitJobs.mockResolvedValue([]);
  const nextPass = async (delay: number) => {
    const before = engine.fitJobs.mock.calls.length;
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(engine.fitJobs).toHaveBeenCalledTimes(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.fitJobs).toHaveBeenCalledTimes(before + 1);
  };
  await runner.scoreUnscored();
  for (const delay of [5, 10, 20, 40, 80, 160, 300, 300])
    await nextPass(delay * 1_000);
  engine.fitJobs.mockImplementationOnce((input) =>
    score({ ...input, jobs: input.jobs.slice(0, 1) }),
  );
  await nextPass(300_000);
  expect(store.unscoredJobIds(2)).toHaveLength(1);
  await nextPass(5_000);
  await nextPass(5_000);
  await nextPass(10_000);
  await runner.scoreUnscored(true);
  engine.fitJobs.mockImplementationOnce(score);
  await nextPass(5_000);
  expect(store.unscoredJobIds(2)).toEqual([]);
});

test("starting a search resets the wait for a pending Fit retry", async () => {
  vi.useFakeTimers();
  const { store, runner, engine } = setup(scriptedAccess().watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("one", 1))] });
  const score = engine.fitJobs.getMockImplementation()!;
  engine.fitJobs.mockResolvedValue([]);
  engine.collectSource.mockResolvedValue({
    cards: [],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  await runner.scoreUnscored();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(engine.fitJobs).toHaveBeenCalledTimes(3);
  await runner.start({ postedWithin: "any" });
  await settledStatus(runner, (status) => status.search?.state === "done");
  const before = engine.fitJobs.mock.calls.length;
  engine.fitJobs.mockImplementationOnce(score);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(engine.fitJobs).toHaveBeenCalledTimes(before);
  await vi.advanceTimersByTimeAsync(1);
  expect(engine.fitJobs).toHaveBeenCalledTimes(before + 1);
  expect(store.unscoredJobIds(1)).toEqual([]);
});

test("an explicit Fit retry releases a rejected request after the input is fixed", async () => {
  const { store, runner, engine } = setup(scriptedAccess().watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("one", 1))] });
  engine.fitJobs.mockRejectedValueOnce(
    new ModelRequestHttpError("Request schema rejected", 400, null),
  );
  await runner.scoreUnscored();
  expect(runner.status().fitError).toBe(NESTOR_REQUEST_REJECTED_MESSAGE);
  expect(await runner.scoreUnscored()).toBe(0);
  expect(await runner.scoreUnscored(true)).toBe(1);
  expect(store.unscoredJobIds(1)).toEqual([]);
});

test("completed sources stay done when scoring saved jobs has no model, including across restart", async () => {
  const access = scriptedAccess();
  const { store, runner, engine, createRunner } = setup(access.watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("saved", 1))] });
  engine.collectSource.mockResolvedValue({
    cards: [],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  const score = engine.fitJobs.getMockImplementation()!;
  engine.fitJobs.mockRejectedValue(new AiProviderNotConfiguredError());
  const { id } = await runner.start({ postedWithin: "any" });
  await settledStatus(runner, (s) => s.search?.state !== "running");
  const expected = {
    search: { id, state: "done", sourcesTotal: 1, sourcesDone: 1 },
    fitChecking: 1,
    fitError: AI_MODEL_NOT_CONFIGURED_MESSAGE,
  };
  expect(runner.status()).toMatchObject(expected);
  expect(createSearchSourcesStore(store).unfinishedIds(id)).toEqual([]);
  runner.suspend();
  expect(readPersistedJobSearchStatus(store)).toMatchObject(expected);
  const reopened = createRunner();
  expect(reopened.status()).toMatchObject(expected);
  engine.fitJobs.mockImplementation(score);
  expect(await reopened.scoreUnscored(true)).toBe(1);
  expect(reopened.status()).toMatchObject({
    search: { id, state: "done" },
    fitChecking: 0,
    fitError: null,
  });
  expect(engine.collectSource).toHaveBeenCalledTimes(1);
});

test("a source's provider refusal cancels the pending Fit continuation", async () => {
  vi.useFakeTimers();
  const access = scriptedAccess();
  const { store, runner, engine } = setup(access.watch);
  store.saveFoundJobs({ searchId: null, jobs: [found(card("one", 1))] });
  const score = engine.fitJobs.getMockImplementation()!;
  engine.fitJobs.mockResolvedValue([]);
  await runner.scoreUnscored();
  engine.collectSource.mockRejectedValue(
    new AggregateError([new ModelRequestHttpError(OUT_OF_CREDIT, 402, null)]),
  );
  await runner.start({ postedWithin: "any" });
  await settledStatus(runner, (status) => status.search?.state === "failed");
  const before = engine.fitJobs.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(engine.fitJobs).toHaveBeenCalledTimes(before);
  expect(store.unscoredJobIds(1)).toHaveLength(1);
  engine.fitJobs.mockImplementationOnce(score);
  access.set("available");
  await vi.advanceTimersByTimeAsync(300);
  expect(store.unscoredJobIds(1)).toEqual([]);
});

test("a refusal from the listing pipeline pauses pending Fit and rate-limited source work", async () => {
  vi.useFakeTimers();
  const access = scriptedAccess();
  const { store, runner, engine, context } = setup(access.watch);
  const sources = createSearchSourcesStore(store);
  const search = { depth: "thorough", postedWithin: "any" } as const;
  const read = engine.readListings.getMockImplementation()!;
  engine.screenCards.mockImplementation(({ cards }) =>
    Promise.resolve({ related: [...cards], seen: [], skipped: 0 }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: [],
      failures: cards.map(({ url }) => ({
        url,
        reason: "HTTP 429",
        rateLimited: true,
        retryAfterMs: 30_000,
        pacingHost: "one.example",
      })),
    }),
  );
  await runner.start(search);
  await settledStatus(runner, (s) => s.search?.state === "done");
  expect(sources.pendingRateLimitContinuations()).toHaveLength(1);

  // A separate search fails during listing reads while both retry timers are armed.
  store.saveFoundJobs({ searchId: null, jobs: [found(card("saved", 1))] });
  engine.fitJobs.mockResolvedValueOnce([]);
  await runner.scoreUnscored();
  const retry = vi.spyOn(runner, "scoreUnscored");
  context.sources = [
    JobDiscoveryTargetSchema.parse({
      id: "two",
      label: "two",
      startingUrl: "https://two.example/",
    }),
  ];
  engine.readListings.mockRejectedValueOnce(
    new AggregateError([new ModelRequestHttpError(OUT_OF_CREDIT, 402, null)]),
  );
  const second = await runner.start(search);
  const failed = await settledStatus(
    runner,
    (s) => s.search?.state === "failed",
  );
  expect(failed.search?.error).toBe(AI_ACCESS_MESSAGES.funding);
  engine.readListings.mockImplementation(read);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(retry).not.toHaveBeenCalled();
  expect(runner.status().search?.id).toBe(second.id);
  expect(sources.pendingRateLimitContinuations()).toHaveLength(1);
  expect(await runner.scoreUnscored()).toBe(0);
  expect(store.unscoredJobIds(1)).toHaveLength(1);
  access.set("available");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(sources.pendingRateLimitContinuations()).toEqual([]);
  expect(store.unscoredJobIds(1)).toEqual([]);
});

test("with Nestor's bundled key the parked search says Nestor's AI is paused and shows no account words", async () => {
  markAiKeyAsNestors("nestor-bundled");
  const { runner, engine } = setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Response(JSON.stringify({ error: { message: OUT_OF_CREDIT } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example.test/v1",
    apiKey: "nestor-bundled",
    model: "scripted",
  });
  engine.screenCards.mockImplementation((input) =>
    screenListingCards({
      client: { chatWithTools: client.chatWithTools.bind(client) },
      cards: input.cards,
      signal: input.signal,
      goals: {
        targetRoles: ["Backend Engineer"],
        relatedRoles: [],
        strategy: "wide_net",
      },
    }),
  );
  await runner.start({ postedWithin: "any" });
  const parked = await settledStatus(runner, (status) => !!status.parked);
  expect(parked.parked).toEqual({
    owner: "nestor",
    message: AI_SERVICE_PAUSED_MESSAGE,
    providerMessage: null,
  });
  expect(parked.search?.state).toBe("running");
});
