import {
  CandidateProfileSchema,
  DiscoveryRunResultSchema,
  JobPostingSchema,
  JobSearchSettingsSchema,
  SourceDebugPhaseEvidenceSchema,
  jobSiteTarget,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  type FoundJob,
  type ListingCard,
  type SavedFitAnswer,
  type JobSearchStatus,
  type JobFitUpdate,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  createJobSitesStore,
  createProfileStore,
  createResumeStore,
  createSearchSourcesStore,
  createSourceAccessStore,
  type JobStore,
  openJobStore,
} from "@nestor/db/job-store";
import {
  createApplicationStore,
  readSavedFitAnswers,
} from "@nestor/db/applications";
import { afterEach, expect, test, vi } from "vitest";
import { createListingSearchEngine, type JobSearchEngine } from "./engine";
import { indexUrlKey } from "./pipeline";
import { createJobSearchRunner } from "./runner";
import { createFitQueue, createFitRequests } from "./fit-queue";
import { recordEmployerPageLocation } from "./employer-page-location";
import {
  fitContextInput,
  fitContextFingerprint,
  fitContextFingerprints,
  fitInputFingerprint,
  LISTING_FIT_SCORER_VERSION,
} from "./fit-input";
import { screenCards as screenListingCards } from "@nestor/browser-agent";
import type { AgentDiscoveryOptions } from "@nestor/browser-runtime";
import {
  createDeterministicJobFinderAiClient,
  createOpenAiCompatibleJobFinderAiClient,
  ModelRequestHttpError,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import { setImmediate as yieldTurn } from "node:timers/promises";
import type { JobSearchContext, JobSearchRunner, JobSearchRunnerDeps } from "./types";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const stores: JobStore[] = [];
const runners: JobSearchRunner[] = [];
const now = "2026-10-25T08:00:00Z";

test("a search keeps a capacity-limited listing screen running, reports its wait, and reads it after recovery", async () => {
  vi.useFakeTimers();
  const { runner, engine, context, store } = setup();
  context.sources = context.sources.slice(0, 1);
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [card(target.id, "Infrastructure Builder")],
      pagesRead: 1,
      complete: true,
      notes: [],
    }),
  );
  const request = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                "[prefill_cap_refused] the cell is at capacity; retry shortly (after 30 s)",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    )
    .mockImplementation(
      () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '{"keep":{"0":1}}' },
                finish_reason: "stop",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
  vi.stubGlobal("fetch", request);
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example/v1",
    apiKey: "synthetic",
    model: "synthetic",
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
  try {
    await runner.start({ postedWithin: "any" });
    // The runner yields through node:timers/promises before starting its work.
    await yieldTurn();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(request).toHaveBeenCalledOnce();
    expect(runner.status().search?.state).toBe("running");
    expect(runner.status().progress?.providerWaiting).toBe(true);
    expect(engine.readListings).not.toHaveBeenCalled();
    expect(
      runner.status().sources.every((source) => source.state !== "failed"),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await finished(runner);
    expect(result.search?.state).toBe("done");
    expect(result.progress?.failed).toBe(0);
    expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
    expect(engine.readListings).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function card(sourceId: string, title = "Backend Engineer"): ListingCard {
  return {
    url: `https://${sourceId}.example/jobs/${title === "Nurse" ? "nurse" : "one"}`,
    title,
    text: `${title} at Real Employer`,
    cardFingerprint: `${sourceId}:${title}`,
    sourceId,
    sourceLabel: sourceId,
  };
}
function found(card: ListingCard): FoundJob {
  return {
    title: card.title,
    company: "Real Employer",
    location: "Remote, Worldwide",
    workModes: ["remote"],
    url: card.url,
    applyUrl: null,
    sourceId: card.sourceId,
    sourceLabel: card.sourceLabel,
    sourceJobId: "one",
    postedAt: "2026-08-01T00:00:00Z",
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
function setup(
  readRemoteCountsAsAnyLocation?: () => boolean,
  file = ":memory:",
) {
  const store = openJobStore(file);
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
      baseResume: { id: "resume", fileName: "synthetic.txt", uploadedAt: now },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["United States"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: ["one", "two"].map((id) =>
      JobDiscoveryTargetSchema.parse({
        id,
        label: id,
        startingUrl: `https://${id}.example/`,
      }),
    ),
    sourceInstructionArtifacts: [],
  };
  const collectSource = vi.fn<JobSearchEngine["collectSource"]>(({ target }) =>
    Promise.resolve({
      cards: [card(target.id), card(target.id, "Nurse")],
      pagesRead: 1,
      complete: true,
      notes: ["All observed pages covered."],
    }),
  );
  const screenCards = vi.fn<JobSearchEngine["screenCards"]>((input) => {
    const saved = new Set(input.knownUrls(input.cards.map((card) => card.url)));
    const seen = new Set(
      input.seenCards(input.cards, "roles").map((card) => card.cardFingerprint),
    );
    const fresh = input.cards.filter(
      (card) => !saved.has(card.url) && !seen.has(card.cardFingerprint),
    );
    return Promise.resolve({
      related: fresh.filter((card) => card.title !== "Nurse"),
      seen: fresh
        .filter((card) => card.title === "Nurse")
        .map((card) => ({
          url: card.url,
          cardFingerprint: card.cardFingerprint,
          roleGoalsKey: "roles",
          verdict: "unrelated",
        })),
      skipped: input.cards.length - fresh.length,
    });
  });
  const readListings = vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
    Promise.resolve({ jobs: cards.map(found), failures: [] }),
  );
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 82,
        summary: "Relevant API ownership.",
        reasons: ["Backend experience"],
        gaps: [],
      })),
    ),
  );
  const engine = { collectSource, screenCards, readListings, fitJobs };
  const onSourceAccessRequested = vi.fn();
  const onSourceCheck = vi.fn<NonNullable<JobSearchRunnerDeps["onSourceCheck"]>>();
  const runner = createJobSearchRunner({
    store,
    engine,
    onSourceAccessRequested,
    onSourceCheck,
    readContext: () => Promise.resolve(context),
    ...(readRemoteCountsAsAnyLocation ? { readRemoteCountsAsAnyLocation } : {}),
  });
  runners.push(runner);
  return { store, context, runner, engine, onSourceAccessRequested, onSourceCheck };
}
function finished(runner: JobSearchRunner): Promise<JobSearchStatus> {
  if (runner.status().search?.state !== "running")
    return Promise.resolve(runner.status());
  return new Promise((resolve) => {
    const off = runner.onStatus((status) => {
      if (status.search?.state !== "running") {
        off();
        resolve(status);
      }
    });
  });
}

test.each([
  ["keepReading", false],
  ["retrySource", false],
  ["keepReading", true],
] as const)(
  "%s while Fit is pending recovers a failed browser read on the same board (restart: %s)",
  async (command, restart) => {
    const { runner, store, context, engine } = setup();
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://board.example/jobs" });
    context.sources = sites.enabled().map(jobSiteTarget);
    const id = context.sources[0]!.id;
    const first = card(id);
    const second = {
      ...card(id, "Platform Engineer"),
      url: "https://board.example/jobs/two",
    };
    const rows = createSearchSourcesStore(store);
    const release = deferred<void>();
    let retry = false;
    const reads: string[] = [];
    engine.collectSource.mockImplementation(
      async ({ target, pageLog, onCards }) => {
        const url = target.startingUrl;
        const resumed = Boolean(pageLog?.links(url));
        const cards = resumed ? [] : [first, second];
        await onCards?.(cards);
        pageLog?.record(url, url, []);
        return {
          cards,
          complete: true,
          resumed,
          pagesRead: resumed ? 0 : 1,
          notes: [],
        };
      },
    );
    engine.readListings.mockImplementation(({ cards, lane }) => {
      reads.push(...cards.map((row) => `${lane} ${row.url}`));
      return Promise.resolve({
        jobs: cards
          .filter((row) => row.url === first.url || retry)
          .map((row) => ({
            ...found(row),
            sourceJobId: row.url,
            facts: { fullListingRead: true },
          })),
        failures: retry
          ? []
          : cards
              .filter((row) => row.url === second.url)
              .map((row) => ({
                url: row.url,
                reason: "Temporary read failure",
                requiresBrowser: lane === "http",
              })),
      });
    });
    engine.fitJobs.mockImplementation(async ({ jobs }) => {
      await release.promise;
      return jobs.map(({ id }) => ({
        id,
        score: 82,
        summary: "Fit",
        reasons: [],
        gaps: [],
      }));
    });
    const started = await runner.start({
      depth: "thorough",
      postedWithin: "any",
    });
    let active = runner;
    try {
      await vi.waitFor(
        () => {
          expect(rows.get(started.id, id)).toMatchObject({
            state: "partial",
            fullReads: 1,
            failedReads: 1,
          });
          expect(rows.get(started.id, id)?.message).toContain(
            "1 listing could not be read.",
          );
          expect(engine.fitJobs).toHaveBeenCalledOnce();
        },
        { timeout: 5000 },
      );
      if (restart) {
        runner.suspend();
        await yieldTurn();
        active = createJobSearchRunner({
          store,
          engine,
          readContext: () => Promise.resolve(context),
        });
        runners.push(active);
        await vi.waitFor(() => expect(engine.fitJobs).toHaveBeenCalledTimes(2));
      }
      retry = true;
      expect((await active[command](Number(id))).id).toBe(started.id);
      await vi.waitFor(() =>
        expect(engine.collectSource).toHaveBeenCalledTimes(2),
      );
    } finally {
      release.resolve();
    }
    const result = await finished(active);
    expect(reads).toEqual([
      `http ${first.url}`,
      `http ${second.url}`,
      `browser ${second.url}`,
      `browser ${second.url}`,
    ]);
    expect(result.search).toMatchObject({
      state: "done",
      sourcesTotal: 1,
      sourcesDone: 1,
      found: 2,
      added: 2,
      scored: 2,
      merged: 0,
    });
    expect(rows.get(started.id, id)).toMatchObject({
      state: "done",
      cards: 2,
      fullReads: 2,
      related: 2,
      failedReads: 0,
      found: 2,
      added: 2,
    });
    expect(rows.pending(started.id)).toEqual([]);
    expect(store.unscoredJobIds(10)).toEqual([]);
  },
);

test("crashes mid-page and during Fit recover only outstanding work and count a shared saved posting once", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-crash-"));
  const { store, context, runner, engine } = setup(
    undefined,
    path.join(dir, "initial.sqlite"),
  );
  const known = card("one");
  const roles = [1, 2, 3, 4].map((n) => ({
    ...card("one", `Engineer ${n}`),
    url: `https://one.example/jobs/engineer-${n}`,
  }));
  const reads: string[] = [];
  const scored: number[] = [];
  const settings = { depth: "thorough", postedWithin: "any" } as const;
  let current = store;
  let live = runner;
  let processNumber = 0;
  const restart = async () => {
    // Capture only committed state, before suspend can flush any dirty rows.
    const snapshot = path.join(dir, `crash-${++processNumber}.sqlite`);
    current.sql("VACUUM INTO ?").run(snapshot);
    live.suspend();
    await yieldTurn();
    current.close();
    current = openJobStore(snapshot);
    live = createJobSearchRunner({
      store: current,
      engine,
      readContext: () => Promise.resolve(context),
    });
  };
  const interrupted = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(Error("Interrupted")), {
        once: true,
      });
    });
  try {
    await runner.start(settings);
    await finished(runner);
    expect(store.stageCounts().found).toBe(1);
    engine.collectSource.mockImplementation(
      async ({ target, pageLog, onCards, signal }) => {
        if (target.id === "two" && processNumber === 0)
          return interrupted(signal);
        const url = target.startingUrl;
        if (pageLog?.links(url))
          return {
            cards: [],
            resumed: true,
            complete: true,
            notes: [],
            pagesRead: 0,
          };
        const cards = target.id === "one" ? [known, ...roles] : [card("two")];
        await onCards?.(cards);
        pageLog?.record(url, url, []);
        return { cards, complete: true, notes: [], pagesRead: 1 };
      },
    );
    engine.readListings.mockImplementation(
      async ({ cards, onRead, signal }) => {
        const jobs: FoundJob[] = [];
        for (const row of cards) {
          if (processNumber === 0 && reads.length === 2)
            return interrupted(signal);
          reads.push(row.url);
          const job = {
            ...found(row),
            sourceJobId: row.url,
            facts: { fullListingRead: true },
          };
          jobs.push(job);
          await onRead?.([row], { jobs: [job], failures: [] });
        }
        return { jobs, failures: [] };
      },
    );
    engine.fitJobs.mockImplementation(async ({ jobs, onBatch, signal }) => {
      const updates = jobs.map(({ id }) => ({
        id,
        score: 82,
        summary: "Fit",
        reasons: [],
        gaps: [],
      }));
      if (processNumber === 1 && !scored.length) {
        scored.push(updates[0]!.id);
        await onBatch?.([updates[0]!]);
      }
      if (processNumber < 2) return interrupted(signal);
      scored.push(...jobs.map(({ id }) => id));
      return updates;
    });
    const { id } = await runner.start(settings);
    await vi.waitFor(
      () =>
        expect(current.searches.get(id)).toMatchObject({
          state: "running",
          found: 2,
          added: 2,
          alreadySaved: 1,
          sourcesDone: 0,
        }),
      { timeout: 5000 },
    );
    await restart();
    await vi.waitFor(
      () =>
        expect(current.searches.get(id)).toMatchObject({
          state: "running",
          found: 4,
          added: 4,
          scored: 1,
          sourcesDone: 2,
        }),
      { timeout: 5000 },
    );
    expect(current.unscoredJobIds(10)).toHaveLength(3);
    engine.collectSource.mockClear();
    await restart();
    await finished(live);
    expect(engine.collectSource).not.toHaveBeenCalled();
    expect(reads).toEqual(roles.map((row) => row.url));
    expect(new Set(scored).size).toBe(4);
    expect(scored).toHaveLength(4);
    expect(current.unscoredJobIds(10)).toEqual([]);
    expect(current.stageCounts().found).toBe(5);
    expect(createSearchSourcesStore(current).get(id, "one")).toMatchObject({
      state: "done",
      cards: 5,
      fullReads: 4,
      found: 4,
      added: 4,
      seen: 1,
      failedReads: 0,
    });
    expect(current.searches.get(id)).toMatchObject({
      state: "done",
      found: 4,
      added: 4,
      scored: 4,
      alreadySaved: 1,
      merged: 0,
      sourcesDone: 2,
      sourcesTotal: 2,
    });
  } finally {
    live.suspend();
    await yieldTurn();
    current.close();
    stores.splice(stores.indexOf(store), 1);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a screening outage with another wave queued releases the runner and Continue reads every eligible role", async () => {
  const { runner, store, context, engine } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://board.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const id = context.sources[0]!.id;
  const cards = Array.from({ length: 401 }, (_, n) => ({
    ...card(id, n % 400 === 0 ? `Engineer ${n}` : "Nurse"),
    url: `https://board.example/jobs/${n}`,
    cardFingerprint: String(n),
  }));
  engine.collectSource.mockImplementation(
    async ({ pageLog, target, onCards }) => {
      const url = target.startingUrl;
      if (pageLog?.links(url))
        return {
          cards: [],
          pagesRead: 0,
          complete: true,
          resumed: true,
          notes: [],
        };
      await onCards?.(cards);
      pageLog?.record(url, url, []);
      return { cards, complete: true, pagesRead: 1, notes: [] };
    },
  );
  engine.screenCards.mockRejectedValueOnce(Error("Temporary screening outage"));
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((row) => ({
        ...found(row),
        sourceJobId: row.url,
        facts: { fullListingRead: true },
      })),
      failures: [],
    }),
  );
  const started = await runner.start({
    depth: "thorough",
    postedWithin: "any",
  });
  const result = await finished(runner);
  expect(result.search).toMatchObject({
    state: "failed",
    error: "Temporary screening outage",
    sourcesDone: 0,
  });
  const rows = createSearchSourcesStore(store);
  expect(rows.cardUrls(started.id, id)).toHaveLength(401);
  const continued = await runner.keepReading();
  const done = await finished(runner);
  expect(done.search).toMatchObject({
    state: "done",
    sourcesDone: 1,
    found: 2,
    added: 2,
    scored: 2,
  });
  expect(rows.get(continued.id, id)).toMatchObject({
    state: "done",
    cards: 401,
    related: 2,
    unrelated: 399,
    fullReads: 2,
    failedReads: 0,
  });
  expect(
    engine.readListings.mock.calls.flatMap(([input]) =>
      input.cards.map((row) => row.url),
    ),
  ).toEqual([cards[0]!.url, cards[400]!.url]);
});

test("Stop between durable planning and the first collection keeps all planned sites available to Continue", async () => {
  const { runner, store, context, engine } = setup();
  const sites = createJobSitesStore(store);
  sites.add({
    text: "https://first.example/jobs\nhttps://second.example/jobs",
  });
  context.sources = sites.enabled().map(jobSiteTarget);
  const started = await runner.start({
    depth: "thorough",
    postedWithin: "any",
  });
  runner.stop();
  expect(engine.collectSource).not.toHaveBeenCalled();
  const results = createSearchSourcesStore(store);
  expect(results.unfinishedIds(started.id)).toEqual(
    context.sources.map((target) => target.id),
  );
  expect(store.searches.get(started.id)).toMatchObject({
    state: "stopped",
    sourcesTotal: 2,
    sourcesDone: 0,
  });
  await runner.keepReading();
  expect((await finished(runner)).search).toMatchObject({
    state: "done",
    sourcesTotal: 2,
    sourcesDone: 2,
  });
  expect(engine.collectSource).toHaveBeenCalledTimes(2);
});

test("Keep reading compares a partial feed's saved evidence even after another site finishes", async () => {
  const { runner, store, context, engine } = setup();
  const sites = createJobSitesStore(store);
  sites.add({
    text: "https://board.example/jobs\nhttps://done.example/jobs\nhttps://slow.example/jobs",
  });
  context.sources = sites.enabled().map(jobSiteTarget);
  const [board, done, slow] = context.sources;
  const held = deferred<void>();
  const initial = "Build APIs from Paris. " + "Published details. ".repeat(250);
  const revised = initial.replace("Paris", "Milan");
  let attempts = 0;
  engine.collectSource.mockImplementation(async ({ target, onCards }) => {
    const empty = { pagesRead: 1, complete: true, notes: [], cards: [] };
    if (target.id === slow!.id) {
      await held.promise;
      return empty;
    }
    if (target.id === done!.id)
      return { ...empty, cards: [card(target.id, "Nurse")] };
    const first = ++attempts === 1;
    const listing = {
      ...card(target.id),
      locationHint: "EU",
      listingText: first ? initial : revised,
    };
    await onCards?.([listing]);
    return {
      ...empty,
      cards: [{ ...listing }],
      complete: !first,
      provider: "Example feed",
      lane: "browser",
    };
  });
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((listing) => ({
        ...found(listing),
        description: listing.listingText!,
        facts: { fullListingRead: true, listingLocation: "EU" },
      })),
      failures: [],
    }),
  );
  const search = await runner.start({ depth: "thorough", postedWithin: "any" });
  const rows = createSearchSourcesStore(store);
  try {
    await vi.waitFor(() => {
      expect(rows.get(search.id, board!.id)?.state).toBe("partial");
      expect(rows.get(search.id, done!.id)?.state).toBe("done");
      expect(runner.status().search?.sourcesDone).toBe(2);
    });
    await runner.keepReading(Number(board!.id));
  } finally {
    held.resolve();
  }
  const result = await finished(runner);
  expect(result.search).toMatchObject({
    sourcesDone: 3,
    found: 2,
    added: 1,
    merged: 1,
  });
  expect(engine.screenCards).toHaveBeenCalledTimes(2);
  expect(engine.readListings).toHaveBeenCalledOnce();
  expect(sites.get(Number(board!.id))).toMatchObject({
    provider: "Example feed",
    lane: "browser",
  });
  const [saved] = store.listJobs({ stage: "found" }).rows;
  expect(store.getJob(saved!.id)).toMatchObject({
    description: revised,
    facts: { fullListingRead: true, listingLocation: "EU" },
  });
});

test("Keep reading retries a directory that failed earlier in the running search", async () => {
  const { runner, store, context, engine } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://board.example/jobs\nhttps://slow.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const [board, slow] = context.sources;
  const index = card(board!.id);
  const role = { ...card(board!.id, "API Engineer"), url: index.url + "/role" };
  const held = deferred<void>();
  let attempts = 0;
  engine.collectSource.mockImplementation(async ({ target }) => {
    const empty = { pagesRead: 1, complete: true, notes: [], cards: [] };
    if (target.id === slow!.id) {
      await held.promise;
      return empty;
    }
    if (target.startingUrl === index.url) {
      if (++attempts === 1)
        return { ...empty, complete: false, notes: ["Directory unavailable"] };
      return { ...empty, cards: [role] };
    }
    return { ...empty, cards: [index] };
  });
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.filter((row) => row.url === role.url).map(found),
      indexes: cards
        .filter((row) => row.url === index.url)
        .map((row) => ({ requestedUrl: row.url, indexUrl: row.url })),
      failures: [],
    }),
  );
  const started = await runner.start({ depth: "thorough", postedWithin: "any" });
  const rows = createSearchSourcesStore(store);
  try {
    await vi.waitFor(() =>
      expect(rows.get(started.id, board!.id)?.state).toBe("partial"),
    );
    await runner.keepReading(Number(board!.id));
  } finally {
    held.resolve();
  }
  const result = await finished(runner);
  expect(attempts).toBe(2);
  expect(result.search).toMatchObject({
    state: "done",
    sourcesTotal: 2,
    sourcesDone: 2,
    added: 1,
    scored: 1,
  });
  const [saved] = store.listJobs({ stage: "found" }).rows;
  expect(store.getJob(saved!.id)?.url).toBe(role.url);
});

test("quit/reopen resumes only the durable unfinished source once, without re-adding its saved jobs", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-search-resume-"));
  const file = path.join(dir, "jobs.sqlite");
  const { store, runner, engine, context } = setup(undefined, file);
  let reopened: JobStore | undefined;
  try {
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((row) => ({
          ...found(row),
          company: `Employer ${row.sourceId}`,
          sourceJobId: row.url,
        })),
        failures: [],
      }),
    );
    engine.collectSource.mockImplementation(
      async ({ target, onCards, signal }) => {
        if (target.id === "two") {
          await onCards?.([card(target.id)]);
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener(
              "abort",
              () => reject(new Error("Search interrupted")),
              {
                once: true,
              },
            ),
          );
        }
        return {
          cards: [card(target.id)],
          pagesRead: 1,
          complete: true,
          notes: [],
        };
      },
    );
    const started = await runner.start({
      depth: "thorough",
      postedWithin: "any",
    });
    await vi.waitFor(() => {
      expect(store.searches.get(started.id)?.sourcesDone).toBe(1);
      expect(store.stageCounts().found).toBe(2);
    });
    runner.suspend();
    await yieldTurn();
    expect(store.searches.get(started.id)?.state).toBe("running");
    store.close();
    stores.splice(stores.indexOf(store), 1);
    reopened = openJobStore(file);
    const next = {
      ...card("two"),
      url: "https://two.example/jobs/new",
      title: "Backend Engineer II",
    };
    engine.collectSource.mockResolvedValue({
      cards: [card("two"), next],
      pagesRead: 1,
      complete: true,
      notes: [],
    });
    engine.collectSource.mockClear();
    engine.readListings.mockClear();
    // The selected target is in the queue even if the site's current config
    // changes or it disappears while the app is closed.
    context.sources = [];
    const restarted = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);
    await restarted.scoreUnscored(); // startup fit recovery shares the live queue
    await finished(restarted);
    expect(
      engine.collectSource.mock.calls.map(([input]) => input.target.id),
    ).toEqual(["two"]);
    expect(
      engine.readListings.mock.calls.flatMap(([input]) =>
        input.cards.map((row) => row.url),
      ),
    ).toEqual([next.url]);
    expect(reopened.stageCounts().found).toBe(3);
    expect(reopened.searches.get(started.id)).toMatchObject({
      state: "done",
      sourcesDone: 2,
      sourcesTotal: 2,
      added: 3,
    });
    expect(createSearchSourcesStore(reopened).pending(started.id)).toEqual([]);
    engine.collectSource.mockClear();
    const again = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(again);
    await yieldTurn();
    expect(engine.collectSource).not.toHaveBeenCalled();
  } finally {
    runner.suspend();
    reopened?.close();
    if (stores.includes(store)) {
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a restart keeps every browser listing read that finished before it and reads only the rest", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-search-browser-reads-"));
  const file = path.join(dir, "jobs.sqlite");
  const { store, runner, engine, context } = setup(undefined, file);
  let reopened: JobStore | undefined;
  const cards = [1, 2, 3].map((n) => ({
    ...card("one"),
    url: `https://one.example/jobs/${n}`,
    title: `Backend Engineer ${n}`,
    cardFingerprint: `one:${n}`,
  }));
  try {
    context.sources = context.sources.slice(0, 1);
    engine.collectSource.mockResolvedValue({
      cards,
      pagesRead: 1,
      complete: true,
      notes: [],
    });
    const browserReads: string[] = [];
    let hold = true;
    engine.readListings.mockImplementation(
      async ({ cards: group, lane, onRead, signal }) => {
        // Every listing on this board needs the browser.
        if (lane !== "browser")
          return {
            jobs: [],
            failures: group.map((row) => ({
              url: row.url,
              reason: "This listing needs a browser read.",
              requiresBrowser: true,
            })),
          };
        const result = { jobs: [] as FoundJob[], failures: [] };
        for (const row of group) {
          browserReads.push(row.url);
          // The app quits while the third listing is being read.
          if (hold && row.url === cards[2]!.url)
            await new Promise<never>((_resolve, reject) =>
              signal.addEventListener(
                "abort",
                () => reject(new Error("Search interrupted")),
                { once: true },
              ),
            );
          const read = {
            jobs: [
              {
                ...found(row),
                sourceJobId: row.url,
                facts: { fullListingRead: true },
              },
            ],
            failures: [],
          };
          result.jobs.push(...read.jobs);
          await onRead?.([row], read);
        }
        return result;
      },
    );
    const started = await runner.start({
      depth: "thorough",
      postedWithin: "any",
    });
    await vi.waitFor(() => {
      expect(store.stageCounts().found).toBe(2);
      expect(browserReads).toContain(cards[2]!.url);
    });
    runner.suspend();
    await yieldTurn();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    reopened = openJobStore(file);
    hold = false;
    browserReads.length = 0;
    engine.readListings.mockClear();
    engine.screenCards.mockClear();
    const restarted = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);
    await vi.waitFor(() =>
      expect(reopened!.searches.get(started.id)?.state).toBe("done"),
    );
    // Only the unfinished browser read resumes, at that same stage.
    expect(browserReads).toEqual([cards[2]!.url]);
    expect(engine.screenCards).not.toHaveBeenCalled();
    expect(
      engine.readListings.mock.calls.map(([input]) => ({
        lane: input.lane,
        urls: input.cards.map((row) => row.url),
      })),
    ).toEqual([{ lane: "browser", urls: [cards[2]!.url] }]);
    expect(
      createSearchSourcesStore(reopened).get(started.id, "one"),
    ).toMatchObject({
      state: "done",
      related: 3,
      fullReads: 3,
      partialReads: 0,
    });
    expect(reopened.stageCounts().found).toBe(3);
    expect(reopened.searches.get(started.id)).toMatchObject({ added: 3 });
  } finally {
    runner.suspend();
    reopened?.close();
    if (stores.includes(store)) {
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["keepReading", "retrySource"] as const)(
  "a saved partial posting remains unfinished and %s retries its browser detail",
  async (command) => {
    const { store, runner, engine, context } = setup();
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://board.example/jobs" });
    context.sources = sites.enabled().map(jobSiteTarget);
    const sourceId = context.sources[0]!.id;
    const listing = card(sourceId);
    engine.collectSource.mockResolvedValue({
      cards: [listing],
      pagesRead: 1,
      complete: true,
      notes: ["The board inventory was collected."],
    });
    let full = false;
    engine.readListings.mockImplementation(({ cards, lane }) =>
      Promise.resolve(
        lane === "http"
          ? {
              jobs: [],
              failures: [
                {
                  url: listing.url,
                  reason: "Only a preview",
                  requiresBrowser: true,
                },
              ],
            }
          : {
              jobs: cards.map((card) => ({
                ...found(card),
                description: full
                  ? "Complete vacancy duties and requirements."
                  : "Visible preview",
                facts: { fullListingRead: full },
              })),
              failures: [],
            },
      ),
    );
    const search = await runner.start({
      depth: "thorough",
      postedWithin: "any",
    });
    await finished(runner);
    const results = createSearchSourcesStore(store);
    expect(results.get(search.id, sourceId)).toMatchObject({
      state: "partial",
      fullReads: 0,
      partialReads: 1,
      failedReads: 0,
    });
    expect(results.get(search.id, sourceId)?.message).toContain(
      "1 listing was read in part.",
    );
    const jobId = store.listJobs({ stage: "found" }).rows[0]!.id;
    expect(store.getJob(jobId)?.facts.fullListingRead).toBe(false);
    full = true;
    engine.readListings.mockClear();
    const resumed = await runner[command](Number(sourceId));
    await finished(runner);
    expect(engine.readListings.mock.calls.map(([input]) => input.lane)).toEqual(
      ["browser"],
    );
    expect(results.get(resumed.id, sourceId)).toMatchObject({
      state: "done",
      fullReads: 1,
      partialReads: 0,
    });
    expect(store.getJob(jobId)?.facts.fullListingRead).toBe(true);
  },
);

test("a sibling returned after a browser navigation error leaves the requested vacancy queued for Keep reading", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://board.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const id = context.sources[0]!.id;
  const listing = { ...card(id), url: "https://board.example/jobs/requested" };
  const sibling = "https://board.example/jobs/other";
  engine.collectSource.mockResolvedValue({
    cards: [listing],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  const attempts: string[] = [];
  const browser = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn(),
    },
    browserRuntime: {
      readRenderedPage: () =>
        Promise.reject(new Error("Navigation interrupted")),
      runAgentDiscovery: (_, options) => {
        attempts.push(options.requestedListing!.url);
        const same = attempts.length > 1;
        return Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: now,
            completedAt: now,
            querySummary: "Read the visible posting",
            warning: same ? null : "The requested posting did not load.",
            jobs: [
              {
                source: "target_site",
                canonicalUrl: same ? listing.url : sibling,
                sourceJobId: same ? "requested" : "other",
                title: same ? listing.title : "Database Engineer",
                company: same ? "Real Employer" : "Another Employer",
                location: "Remote",
                description: "Maintain database infrastructure.",
                workMode: [],
                applyPath: "unknown",
                easyApplyEligible: false,
                discoveredAt: now,
                salaryText: null,
                requestedListingMatch: {
                  same,
                  reason: "Observed posting identity",
                },
                listingDetailFetch: {
                  attemptedAt: now,
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read the visible vacancy.",
                },
              },
            ],
          }),
        );
      },
    },
  });
  engine.readListings.mockImplementation((input) =>
    input.lane === "browser"
      ? browser.readListings(input)
      : Promise.resolve({
          jobs: [],
          failures: [
            { url: listing.url, reason: "Script shell", requiresBrowser: true },
          ],
        }),
  );
  const rows = createSearchSourcesStore(store);
  const first = await runner.start({ depth: "quick", postedWithin: "any" });
  await finished(runner);
  expect(rows.get(first.id, id)).toMatchObject({
    state: "partial",
    failedReads: 1,
    fullReads: 0,
  });
  expect(rows.get(first.id, id)?.message).toContain(
    "The requested posting did not load.",
  );
  expect(rows.deferredBrowserUrls(first.id, id)).toEqual([listing.url]);
  expect(store.findKnownUrls([sibling, listing.url])).toEqual([sibling]);
  const next = await runner.keepReading(Number(id));
  await finished(runner);
  expect(attempts).toEqual([listing.url, listing.url]);
  expect(rows.get(next.id, id)).toMatchObject({
    state: "done",
    failedReads: 0,
    fullReads: 1,
  });
  expect(store.findKnownUrls([listing.url])).toEqual([listing.url]);
});

test("Keep reading an edited site leaves the previous address's work out of its coverage", async () => {
  const { store, runner, engine, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://previous.example/jobs" });
  const site = sites.enabled()[0]!;
  context.sources = [jobSiteTarget(site)];
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [{ ...card(target.id), url: `${target.startingUrl}/first` }],
      pagesRead: 1,
      complete: false,
      notes: ["This source has more listings to read."],
    }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((listing) => ({
        ...found(listing),
        company: new URL(listing.url).hostname,
        facts: { fullListingRead: false },
      })),
      failures: [],
    }),
  );
  const first = await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  const results = createSearchSourcesStore(store);
  expect(results.cardUrls(first.id, String(site.id))).toEqual([
    "https://previous.example/jobs/first",
  ]);

  sites.update({ id: site.id, url: "https://replacement.example/jobs" });
  engine.readListings.mockClear();
  const continued = await runner.keepReading(site.id);
  await finished(runner);
  expect(
    engine.readListings.mock.calls.flatMap(([input]) =>
      input.cards.map((listing) => listing.url),
    ),
  ).toEqual(["https://replacement.example/jobs/first"]);
  expect(results.get(continued.id, String(site.id))).toMatchObject({
    url: "https://replacement.example/jobs",
    cards: 1,
  });
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
});

test("a Quick page boundary and failed detail keep the next search on HTTP", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  const id = sites.add({ text: "https://http.example/jobs" }).firstAddedId!;
  const target = jobSiteTarget(sites.get(id)!);
  context.sources = [target];
  const listing = card(target.id);
  engine.collectSource.mockImplementation(({ pageLog }) => {
    const entry = target.startingUrl;
    pageLog?.record(entry, entry, [entry + "?next"]);
    return Promise.resolve({
      cards: [listing],
      pagesRead: 1,
      complete: true,
      stoppedAtBoundary: true,
      notes: [],
    });
  });
  engine.readListings.mockResolvedValueOnce({
    jobs: [],
    failures: [{ url: listing.url, reason: "HTTP 503" }],
  });
  const settings = { depth: "quick", postedWithin: "week" } as const;
  await runner.start(settings);
  await finished(runner);
  await runner.start(settings);
  await finished(runner);
  expect(engine.collectSource.mock.calls.map(([i]) => i.lane)).toEqual([
    "http",
    "http",
  ]);
  expect(sites.get(id)?.lane).toBe("http");
  expect(engine.readListings).toHaveBeenCalledTimes(2);
});

test.each(["quick", "thorough"] as const)(
  "a fresh %s browser inventory with prior coverage reconciles pending cards only after collection",
  async (depth) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { runner, engine, context, store } = setup();
      const target = context.sources[0]!;
      context.sources = [target];
      const entry = target.startingUrl;
      const pending = card(target.id);
      const rows = createSearchSourcesStore(store);
      const first = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
      rows.plan(first.id, target, false);
      rows.cardQueue(first.id).push([pending]);
      rows.saveNavigation(first.id, target.id, entry, {
        currentUrl: entry + "?next",
        visitedUrls: [entry],
        savedAt: now,
        collected: 1,
        stepCount: 2,
      });
      store.searches.finish(first.id, "stopped");
      const known = vi.fn();
      const browser = createListingSearchEngine({
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools: vi.fn(),
        },
        browserRuntime: {
          runAgentDiscovery: async (_, options) => {
            known(await options.lookupKnownUrls?.([pending.url]));
            await vi.advanceTimersByTimeAsync(1_000);
            return DiscoveryRunResultSchema.parse({
              source: "target_site",
              startedAt: now,
              completedAt: now,
              querySummary: "All in-scope listings covered.",
              warning: null,
              agentMetadata: {
                phaseCompletionMode: "structured_finish",
                incomplete: false,
                pagesCovered: 1,
              },
              jobs: [],
            });
          },
        },
      });
      engine.collectSource.mockImplementation((input) =>
        browser.collectSource(input),
      );
      const next = await runner.start({ depth, postedWithin: "any" });
      await finished(runner);
      expect(known).toHaveBeenCalledWith([]);
      expect(rows.get(next.id, target.id)).toMatchObject({
        state: "done",
        cards: depth === "quick" ? 1 : 0,
      });
      expect(engine.readListings).toHaveBeenCalledTimes(
        depth === "quick" ? 1 : 0,
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

test("ordinary Quick search after another site and a DB reopen reads fresh and previously deferred roles once", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-cumulative-"));
  const file = path.join(dir, "jobs.sqlite");
  const { store, runner, engine, context } = setup(undefined, file);
  const [a, b] = context.sources;
  const entry = a!.startingUrl;
  const nextPage = entry + "?view=next";
  const unread = {
    title: "Platform Engineer",
    company: "Northwind",
    filters: ["Remote"],
    control: "Open Platform Engineer",
    cursor: "AbC+/==:001",
    nextStep: "Open the card and read its link.",
  };
  let reopened: JobStore | undefined;
  try {
    context.sources = [a!];
    engine.collectSource.mockImplementationOnce(({ navigation, pageLog }) => {
      expect(navigation?.read(entry)).toBeNull();
      pageLog?.record(entry, entry, [nextPage]);
      navigation?.save(entry, {
        currentUrl: nextPage,
        visitedUrls: [entry, nextPage],
        savedAt: now,
        collected: 1,
        stepCount: 9,
        deferredWork: [unread],
        unreadPages: [{ url: nextPage, parts: 2 }],
        outcome: {
          complete: false,
          pagesRead: 2,
          notes: ["The role drawer stalled."],
        },
      });
      return Promise.resolve({
        cards: [card("one")],
        complete: false,
        pagesRead: 2,
        notes: ["The role drawer stalled."],
      });
    });
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((item) => ({
          ...found(item),
          sourceJobId: item.url,
          company: item.title,
          postedAt: new Date().toISOString(),
          facts: { fullListingRead: true },
        })),
        failures: [],
      }),
    );
    const first = await runner.start({
      depth: "quick",
      postedWithin: "week",
      note: "Platform roles",
    });
    await finished(runner);
    const rows = createSearchSourcesStore(store);
    expect(rows.get(first.id, "one")).toMatchObject({
      state: "partial",
      added: 1,
    });
    expect(rows.cardOutcomes(first.id, "one")).toHaveLength(1);
    context.sources = [b!];
    await runner.start({ depth: "quick", postedWithin: "any" });
    await finished(runner);
    expect(rows.navigation(first.id, "one", entry)?.deferredWork).toEqual([
      unread,
    ]);
    runner.suspend();
    await yieldTurn();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    reopened = openJobStore(file);
    context.sources = [a!];
    const restarted = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);
    const filtered = entry + "?role=platform&location=remote";
    const observed = vi.fn<
      (
        urls: string[],
        checkpoint: AgentDiscoveryOptions["resumeCheckpoint"],
        request: AgentDiscoveryOptions["searchRequest"],
      ) => void
    >();
    const browser = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: vi.fn(),
      },
      browserRuntime: {
        runAgentDiscovery: async (_source, options) => {
          observed(
            options.startingUrls,
            options.resumeCheckpoint,
            options.searchRequest,
          );
          await options.onCheckpoint?.({
            ...options.resumeCheckpoint!,
            currentUrl: filtered,
            lastStableUrl: filtered,
            visitedUrls: [entry, filtered],
            remainingWork: [],
            deferredWork: [],
            unreadPages: [],
            stepCount: 3,
          });
          const job = (id: string, title: string) =>
            JobPostingSchema.parse({
              source: "target_site",
              canonicalUrl: entry + "jobs/" + id,
              sourceJobId: id,
              title,
              company: title,
              location: "Remote",
              description: title + " duties",
              workMode: [],
              applyPath: "unknown",
              easyApplyEligible: false,
              discoveredAt: now,
              salaryText: null,
            });
          const fresh = job("fresh", "Infrastructure Engineer");
          const drawer = options.resumeCheckpoint?.deferredWork?.[0]?.title;
          return Promise.resolve(
            DiscoveryRunResultSchema.parse({
              source: "target_site",
              startedAt: now,
              completedAt: now,
              inventoryCompleteness: "complete",
              querySummary: "Read both batches",
              warning: null,
              jobs: drawer ? [fresh, job("drawer", drawer), fresh] : [],
            }),
          );
        },
      },
    });
    engine.collectSource.mockImplementationOnce((input) =>
      browser.collectSource(input),
    );
    engine.readListings.mockClear();
    const second = await restarted.start({
      depth: "quick",
      postedWithin: "any",
      note: "Include infrastructure",
    });
    await finished(restarted);
    expect(observed).toHaveBeenCalledExactlyOnceWith(
      [entry],
      expect.objectContaining({
        currentUrl: entry,
        visitedUrls: [],
        stepCount: 0,
        collectedEarlier: 0,
        deferredWork: [unread],
        priorCoverage: {
          currentUrl: nextPage,
          visitedUrls: [entry, nextPage],
          savedAt: now,
          collected: 1,
          indexPages: [{ url: entry, links: [nextPage] }],
          pagesRead: 2,
          notes: ["The role drawer stalled."],
          unreadPages: [{ url: nextPage, parts: 2 }],
        },
      }),
      expect.objectContaining({
        intent: "Include infrastructure",
        depth: "quick",
        postedWithin: "any",
        sourceIds: ["one"],
      }),
    );
    expect(
      engine.readListings.mock.calls
        .flatMap(([input]) => input.cards.map((c) => c.url))
        .sort(),
    ).toEqual([entry + "jobs/drawer", entry + "jobs/fresh"]);
    const results = createSearchSourcesStore(reopened);
    expect(results.get(second.id, "one")).toMatchObject({
      state: "done",
      cards: 2,
      added: 2,
      seen: 0,
    });
    expect(results.navigation(first.id, "one", entry)).toBeNull();
    expect(results.navigation(second.id, "one", entry)).toBeNull();
    for (const id of [first.id, second.id]) {
      expect(results.cardUrls(id, "one")).toEqual([]);
      expect(results.pageLog(id, "one").restored).toBe(0);
    }
    restarted.suspend();
    await yieldTurn();
    reopened.close();
    reopened = openJobStore(file);
    const again = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(again);
    observed.mockClear();
    engine.collectSource.mockImplementationOnce((input) =>
      browser.collectSource(input),
    );
    await again.start({
      depth: "thorough",
      postedWithin: "month",
      note: "Data roles",
    });
    await finished(again);
    expect(observed).toHaveBeenCalledTimes(1);
    const [urls, checkpoint, request] = observed.mock.calls[0]!;
    expect(urls).toEqual([entry]);
    expect(request).toMatchObject({
      intent: "Data roles",
      depth: "thorough",
      postedWithin: "month",
    });
    expect(checkpoint).toMatchObject({
      currentUrl: entry,
      visitedUrls: [],
      stepCount: 0,
      collectedEarlier: 0,
      priorCoverage: {
        visitedUrls: [entry, nextPage, filtered],
        notes: [],
        unreadPages: [],
        indexPages: [],
      },
    });
    expect(checkpoint?.deferredWork).toBeUndefined();
    expect(checkpoint?.remainingWork).toBeUndefined();
    expect(checkpoint?.unreadPages).toBeUndefined();
    again.suspend();
  } finally {
    runner.suspend();
    reopened?.close();
    if (stores.includes(store)) {
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collection pages and browser progress survive a restart and reach the engine again", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-search-pages-"));
  const file = path.join(dir, "jobs.sqlite");
  const { store, runner, engine, context } = setup(undefined, file);
  let reopened: JobStore | undefined;
  try {
    context.sources = context.sources.slice(0, 1);
    engine.collectSource.mockImplementation(
      async ({ pageLog, navigation, onCards, signal }) => {
        await onCards?.([card("one")]);
        pageLog?.record(
          "https://one.example/?page=1",
          "https://one.example/?page=1",
          ["https://one.example/?page=2"],
        );
        navigation?.save("https://one.example/", {
          currentUrl: "https://one.example/?page=2",
          visitedUrls: ["https://one.example/", "https://one.example/?page=2"],
          collected: 1,
          stepCount: 4,
          savedAt: now,
        });
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("Search interrupted")),
            { once: true },
          ),
        );
      },
    );
    const started = await runner.start({ postedWithin: "any" });
    await vi.waitFor(() => expect(store.stageCounts().found).toBe(1));
    runner.suspend();
    await yieldTurn();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    reopened = openJobStore(file);
    const seen = deferred<{
      lane: "http" | "browser";
      links: readonly string[] | null;
      progress: unknown;
    }>();
    engine.collectSource.mockImplementation(({ lane, pageLog, navigation }) => {
      seen.resolve({
        lane,
        links: pageLog?.links("https://one.example/?page=1") ?? null,
        progress: navigation?.read("https://one.example/") ?? null,
      });
      return Promise.resolve({
        cards: [],
        pagesRead: 1,
        complete: true,
        resumed: true,
        notes: [],
      });
    });
    const restarted = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);
    const restored = await seen.promise;
    expect(restored.lane).toBe("browser");
    expect(restored.links).toEqual(["https://one.example/?page=2"]);
    expect(restored.progress).toMatchObject({
      currentUrl: "https://one.example/?page=2",
      collected: 1,
    });
    await vi.waitFor(() =>
      expect(reopened!.searches.get(started.id)?.state).toBe("done"),
    );
    // A resumed inventory without the earlier cards does not drop them.
    expect(reopened.stageCounts().found).toBe(1);
    // A settled source keeps no resume state.
    const rows = createSearchSourcesStore(reopened);
    expect(rows.pageLog(started.id, "one").restored).toBe(0);
    expect(
      rows.navigation(started.id, "one", "https://one.example/"),
    ).toBeNull();
  } finally {
    runner.suspend();
    reopened?.close();
    if (stores.includes(store)) {
      store.close();
      stores.splice(stores.indexOf(store), 1);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pre-queue crash resumes waiting/searching rows and leaves settled sources alone", async () => {
  const { store, runner, engine, context } = setup();
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough" }),
    2,
  );
  const rows = createSearchSourcesStore(store);
  for (const target of context.sources)
    rows.put(search.id, {
      sourceId: target.id,
      label: target.label,
      url: target.startingUrl,
      state: target.id === "one" ? "done" : "searching",
      lane: "http",
      phase: null,
      cards: 0,
      related: 0,
      unrelated: 0,
      seen: 0,
      failedReads: 0,
      found: 0,
      added: 0,
      hidden: 0,
      message: null,
    });
  store.searches.count(search.id, { sourcesDone: 1 });
  context.sources = [
    ...context.sources,
    JobDiscoveryTargetSchema.parse({
      id: "new-site",
      label: "Added while closed",
      startingUrl: "https://new.example/jobs",
    }),
  ];
  runner.suspend();
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await finished(restarted);
  expect(
    engine.collectSource.mock.calls.map(([input]) => input.target.id),
  ).toEqual(["two"]);
  expect(store.searches.get(search.id)).toMatchObject({
    state: "done",
    sourcesTotal: 2,
    sourcesDone: 2,
  });
});

test("a crash after durable planning and before any source starts loses no queue items", async () => {
  const { store, engine, context } = setup();
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough" }),
    context.sources.length,
  );
  const rows = createSearchSourcesStore(store);
  store.transaction(() => {
    for (const target of context.sources) rows.plan(search.id, target, false);
  });
  // A new runner has no volatile state from the crashed process and must use
  // the committed plan even though no progress row was ever written.
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve({ ...context, sources: [] }),
  });
  runners.push(restarted);
  await finished(restarted);
  expect(
    engine.collectSource.mock.calls.map(([input]) => input.target.id).sort(),
  ).toEqual(["one", "two"]);
  expect(store.searches.get(search.id)).toMatchObject({
    state: "done",
    sourcesDone: 2,
    sourcesTotal: 2,
  });
});

test("a crash recovers accepted card facts when the source's fresh inventory is incomplete", async () => {
  const { store, engine, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough", postedWithin: "any" }),
    1,
  );
  const rows = createSearchSourcesStore(store);
  rows.plan(search.id, context.sources[0]!, false);
  const accepted = card("one");
  rows.cardQueue(search.id).push([accepted]);
  // The crashed process had already leased this card for screening.
  rows.cardQueue(search.id).take("one", 400);
  engine.collectSource.mockResolvedValue({
    cards: [],
    pagesRead: 1,
    complete: false,
    notes: ["Coverage incomplete."],
  });
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await finished(restarted);
  expect(
    engine.readListings.mock.calls.flatMap(([input]) =>
      input.cards.map((card) => card.url),
    ),
  ).toEqual([accepted.url]);
  expect(store.stageCounts().found).toBe(1);
  // The partial source still has more index work to do. Its acknowledged
  // card remains as an address, with no listing body left to lease again.
  expect(rows.cardQueue(search.id).take("one", 400)).toEqual([]);
  expect(rows.cardOutcomes(search.id, "one")).toEqual([
    { outcome: "related", total: 1 },
  ]);
  expect(store.searches.get(search.id)).toMatchObject({
    state: "done",
    sourcesDone: 1,
  });
});

test("a crash after directory collection keeps its leased detail even on an older queue without origins", async () => {
  const { store, engine, context, runner } = setup();
  runner.suspend();
  const target = context.sources[0]!;
  context.sources = [target];
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough", postedWithin: "any" }),
    1,
  );
  const rows = createSearchSourcesStore(store);
  rows.plan(search.id, target, false);
  const index = target.startingUrl + "departments";
  const role = { ...card(target.id), url: index + "/staff" };
  const queue = rows.cardQueue(search.id);
  queue.push([role]);
  queue.take(target.id, 1);
  rows.saveNavigation(search.id, target.id, index, {
    currentUrl: index,
    visitedUrls: [index],
    collected: 1,
    stepCount: 2,
    savedAt: now,
    outcome: { complete: true, pagesRead: 1, notes: [] },
  });
  engine.collectSource.mockResolvedValue({
    cards: [],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await vi.waitFor(() =>
    expect(rows.get(search.id, target.id)?.state).toBe("done"),
  );
  expect(engine.collectSource).toHaveBeenCalledOnce();
  expect(engine.readListings.mock.calls[0]?.[0].cards[0]?.url).toBe(role.url);
  expect(rows.cardUrls(search.id, target.id)).toEqual([]);
});

test("a resumed source's complete fresh inventory drops queued cards the site no longer lists", async () => {
  const { store, engine, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough", postedWithin: "any" }),
    1,
  );
  const rows = createSearchSourcesStore(store);
  rows.plan(search.id, context.sources[0]!, false);
  const listed = card("one", "Backend Engineer");
  const removed = {
    ...card("one", "Platform Engineer"),
    url: "https://one.example/removed",
  };
  rows.cardQueue(search.id).push([listed, removed]);
  engine.collectSource.mockResolvedValue({
    cards: [listed],
    pagesRead: 1,
    complete: true,
    notes: ["All observed pages covered."],
  });
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await finished(restarted);
  const screened = engine.screenCards.mock.calls.flatMap(([input]) =>
    input.cards.map((card) => card.url),
  );
  expect(screened).toContain(listed.url);
  expect(screened).not.toContain(removed.url);
  expect(store.stageCounts().found).toBe(1);
  expect(rows.list({ searchId: search.id }).rows[0]).toMatchObject({
    state: "done",
    cards: 1,
  });
});

test("a listing the site answers as removed is closed and counted without a read", async () => {
  const { runner, engine, store, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const removedOnScreen = {
    ...card("one", "Data Engineer"),
    url: "https://one.example/gone-1",
  };
  const removedOnRead = {
    ...card("one", "Platform Engineer"),
    url: "https://one.example/gone-2",
  };
  engine.collectSource.mockResolvedValue({
    cards: [card("one"), removedOnScreen, removedOnRead],
    pagesRead: 1,
    complete: true,
    notes: ["All observed pages covered."],
  });
  engine.screenCards.mockImplementation(({ cards }) =>
    Promise.resolve({
      related: cards.filter((row) => row.url !== removedOnScreen.url),
      seen: [],
      skipped: 0,
      gone: [removedOnScreen.url],
    }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.filter((row) => row.url !== removedOnRead.url).map(found),
      failures: [],
      closed: [removedOnRead.url],
    }),
  );
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  expect(
    engine.readListings.mock.calls.some(([input]) => input.lane === "browser"),
  ).toBe(false);
  expect(store.stageCounts().found).toBe(1);
  const row = createSearchSourcesStore(store).list({}).rows[0];
  expect(row?.state).toBe("done");
  expect(row?.failedReads).toBe(0);
  expect(row?.message).toContain(
    "2 removed by the site (HTTP 404 or 410), recorded closed without a read.",
  );
});

test("recovered card processing starts while another source is still collecting", async () => {
  const { store, engine, context } = setup();
  const search = store.searches.start(
    JobSearchSettingsSchema.parse({ depth: "thorough", postedWithin: "any" }),
    2,
  );
  const rows = createSearchSourcesStore(store);
  for (const target of context.sources) rows.plan(search.id, target, false);
  rows.cardQueue(search.id).push([card("one")]);
  const gate = deferred<void>();
  engine.collectSource.mockImplementation(async ({ target }) => {
    if (target.id === "two") await gate.promise;
    return {
      cards: target.id === "one" ? [card("one")] : [],
      pagesRead: 1,
      complete: true,
      notes: [],
    };
  });
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  try {
    await vi.waitFor(() => expect(store.stageCounts().found).toBe(1));
    expect(restarted.status().search?.state).toBe("running");
  } finally {
    gate.resolve();
    await finished(restarted);
  }
});

test("the person's explicit Stop is retained and never auto-resumed", async () => {
  const { store, runner, engine, context } = setup();
  engine.collectSource.mockImplementation(async ({ signal }) => {
    await new Promise<void>((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("Stopped")), {
        once: true,
      }),
    );
    return { cards: [], pagesRead: 0, complete: false, notes: [] };
  });
  await runner.start({ depth: "thorough" });
  await yieldTurn();
  runner.stop();
  engine.collectSource.mockClear();
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await yieldTurn();
  expect(engine.collectSource).not.toHaveBeenCalled();
  expect(restarted.status().search?.state).toBe("stopped");
});

test("streamed matches persist before screening finishes and final results do not reread or recount them", async () => {
  const { runner, engine, store } = setup();
  const gate = deferred<void>();
  engine.screenCards.mockImplementation(async ({ cards, onRelated }) => {
    const related = cards.filter((card) => card.title !== "Nurse");
    await onRelated?.(related);
    await onRelated?.(related);
    await gate.promise;
    return { related, seen: [], skipped: 0 };
  });
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() => expect(store.stageCounts().found).toBe(1));
  expect(runner.status().search?.state).toBe("running");
  expect(engine.readListings).toHaveBeenCalledTimes(2);
  gate.resolve();
  await finished(runner);
  expect(engine.readListings).toHaveBeenCalledTimes(2);
  const sources = createSearchSourcesStore(store).list({}).rows;
  expect(sources.map((source) => source.found)).toEqual([1, 1]);
  expect(sources.map((source) => source.related)).toEqual([1, 1]);
});

test("Stop retains streamed matches while the remaining screening is unfinished", async () => {
  const { runner, engine, store } = setup();
  engine.screenCards.mockImplementation(
    async ({ cards, onRelated, signal }) => {
      await onRelated?.(cards.filter((card) => card.title !== "Nurse"));
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new Error("Search stopped")),
          {
            once: true,
          },
        ),
      );
      return { related: [], seen: [], skipped: 0 };
    },
  );
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() => expect(store.stageCounts().found).toBe(1));
  runner.stop();
  await finished(runner);
  expect(store.stageCounts().found).toBe(1);
  expect(runner.status().search?.state).toBe("stopped");
});

test("a source completed entirely by streamed matches keeps its finished phase and counts", async () => {
  const { runner, engine, store } = setup();
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [card(target.id)],
      pagesRead: 1,
      complete: true,
      notes: [],
    }),
  );
  engine.screenCards.mockImplementation(async ({ cards, onRelated }) => {
    await onRelated?.([...cards]);
    return { related: [...cards], seen: [], skipped: 0 };
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const sources = createSearchSourcesStore(store).list({}).rows;
  expect(sources.map((source) => source.phase)).toEqual([null, null]);
  expect(sources.map((source) => source.related)).toEqual([1, 1]);
  expect(sources.map((source) => source.found)).toEqual([1, 1]);
});

test.each([false, true])(
  "source retry keeps its ticket until detail reads finish (blocked=%s)",
  async (blocked) => {
    const { runner, engine, store, context } = setup();
    const sites = createJobSitesStore(store),
      access = createSourceAccessStore(store);
    sites.add({ text: "https://locked.example/jobs" });
    context.sources = sites.enabled().map(jobSiteTarget);
    access.request(1, "Sign in");
    const pending =
      deferred<Awaited<ReturnType<JobSearchEngine["readListings"]>>>();
    engine.collectSource.mockResolvedValue({
      cards: [card("1")],
      pagesRead: 1,
      complete: true,
      notes: [],
    });
    engine.readListings.mockImplementation(() => pending.promise);
    await runner.retrySource(1);
    await vi.waitFor(() => expect(engine.readListings).toHaveBeenCalled());
    expect(access.pending(1)).toBe(true);
    pending.resolve(
      blocked
        ? {
            jobs: [],
            failures: [
              {
                url: card("1").url,
                reason: "Verification required",
                needsYou: true,
                blockedBy: "sign_in",
              },
            ],
          }
        : { jobs: [found(card("1"))], failures: [] },
    );
    await finished(runner);
    expect(access.pending(1)).toBe(blocked);
  },
);
afterEach(() => {
  for (const runner of runners.splice(0)) runner.stop();
  for (const store of stores.splice(0)) store.close();
});

test("an accessible entry page cannot finish a partial filtered search or discard its next step", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://board.example/jobs" });
  const [site] = sites.enabled();
  const target = jobSiteTarget(site!);
  context.sources = [target];
  sites.record(site!.id, { lane: "browser" }, false);
  const entry = target.startingUrl;
  const pages = Array.from(
    { length: 6 },
    (_, i) => entry + "?role=platform&order=relevance&page=" + (i + 1),
  );
  const next = {
    url: entry + "?role=platform&order=relevance&page=7",
    filters: ["Platform", "Relevance"],
    covered: "Pages 1–6",
    nextStep: "Read pages 7–22 via Next.",
  };
  const report = "Read pages 1–6 by relevance. Pages 7–22 remain unread.";
  const calls: AgentDiscoveryOptions[] = [];
  const rendered = vi
    .fn()
    .mockResolvedValueOnce({
      finalUrl: entry,
      html: "<title>Just a moment...</title>",
    })
    .mockResolvedValue({
      finalUrl: entry,
      html: '<main><h1>Open jobs</h1><article><h2><a href="/jobs/entry">Platform engineer</a></h2><p>Example Company</p><p>Berlin</p></article></main>',
    });
  const browser = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn(),
    },
    browserRuntime: {
      readRenderedPage: rendered,
      runAgentDiscovery: async (_, options) => {
        calls.push(options);
        const resumed = calls.length > 1;
        const currentUrl = resumed ? next.url : pages.at(-1)!;
        const job = JobPostingSchema.parse({
          source: "target_site",
          canonicalUrl: entry + (resumed ? "/later" : "/first"),
          sourceJobId: resumed ? "later" : "first",
          title: "Platform engineer",
          company: "Example",
          location: "Remote",
          description: "Build and maintain systems.",
          workMode: [],
          applyPath: "unknown",
          easyApplyEligible: false,
          salaryText: null,
          discoveredAt: now,
        });
        await options.onCheckpoint?.({
          revision: 1,
          currentUrl,
          lastStableUrl: currentUrl,
          savedAt: now,
          visitedUrls: [entry, ...pages, ...(resumed ? [next.url] : [])],
          collectedJobs: [job],
          stepCount: 12,
          phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
          remainingWork: [],
          deferredWork: resumed ? [] : [next],
          unreadPages: [],
        });
        return DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: now,
          completedAt: now,
          querySummary: "Platform",
          warning: null,
          jobs: [job],
          agentMetadata: {
            incomplete: !resumed,
            pagesCovered: resumed ? 16 : 6,
            phaseCompletionMode: "structured_finish",
            phaseCompletionReason: resumed ? "Read the rest." : report,
          },
        });
      },
    },
  });
  engine.collectSource.mockImplementation((input) =>
    browser.collectSource(input),
  );
  const rows = createSearchSourcesStore(store);
  const first = await runner.start({ depth: "quick", postedWithin: "month" });
  const status = await finished(runner);
  const row = rows.get(first.id, target.id);
  expect(row?.message).toContain(report);
  expect(row?.message).not.toContain("all observed pages covered");
  expect(row).toMatchObject({ state: "partial", failedReads: 0 });
  expect(status.progress).toMatchObject({ partial: 1, failed: 0 });
  expect(rows.failure(first.id, target.id)).toBeNull();
  expect(rows.navigation(first.id, target.id, entry)).toMatchObject({
    currentUrl: pages.at(-1),
    visitedUrls: [entry, ...pages],
    deferredWork: [next],
    outcome: { complete: false, pagesRead: 6, notes: [report] },
  });
  const second = await runner.keepReading(site!.id);
  await finished(runner);
  expect(calls).toHaveLength(2);
  expect(calls[1]?.searchRequest).toMatchObject({
    depth: "thorough",
    postedWithin: "month",
  });
  expect(calls[1]?.resumeCheckpoint).toMatchObject({
    currentUrl: pages.at(-1),
    visitedUrls: [entry, ...pages],
    deferredWork: [next],
  });
  expect(rows.get(second.id, target.id)).toMatchObject({ state: "done" });
});

test("a source stays partial with the model's unfinished-work report after its saved jobs are read", async () => {
  const { runner, engine, store } = setup();
  const report =
    "Read API page 1 of 53. Pages 2–53 and the visible remaining cards are unread.";
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [card(target.id)],
      pagesRead: 1,
      complete: false,
      notes: [report],
    }),
  );
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const rows = createSearchSourcesStore(store).list({}).rows;
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.state).toBe("partial");
    expect(row.message).toContain(report);
  }
});

test("a remote-policy change during a model call cannot save an old score; retry judges with the new policy", async () => {
  let remoteCountsAsAnyLocation = true;
  const { runner, engine, store } = setup(() => remoteCountsAsAnyLocation);
  const first = deferred<JobFitUpdate[]>();
  engine.fitJobs.mockImplementationOnce(({ context }) => {
    expect(context.remoteCountsAsAnyLocation).toBe(true);
    return first.promise;
  });
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() => expect(engine.fitJobs).toHaveBeenCalledTimes(1));
  const id = engine.fitJobs.mock.calls[0]![0].jobs[0]!.id;
  remoteCountsAsAnyLocation = false;
  first.resolve([
    { id, score: 92, summary: "Old policy", reasons: [], gaps: [] },
  ]);
  await finished(runner);
  expect(store.getJob(id)?.fitScore).toBeNull();
  expect(runner.status().search?.error).toBeNull();
  engine.fitJobs.mockImplementation(({ jobs, context }) => {
    expect(context.remoteCountsAsAnyLocation).toBe(false);
    return Promise.resolve(
      jobs.map(({ id }) => ({
        id,
        score: 45,
        summary: "New policy",
        reasons: [],
        gaps: [],
      })),
    );
  });
  expect(await runner.scoreUnscored()).toBe(1);
  expect(store.getJob(id)?.fitScore).toBe(45);
});

test("a background search merges all sightings before fitting; repeat reads and fits no saved jobs", async () => {
  const { runner, engine, store } = setup();
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  const judged = engine.fitJobs.mock.calls[0]![0].jobs[0]!;
  expect(judged.sightings).toHaveLength(2);
  expect(judged.description).toContain(
    "Requirements: SQL and distributed systems.",
  );
  expect(store.getJob(judged.id)?.fitScore).toBe(82);
  expect(runner.status().search?.alreadySaved).toBe(0);
  const completedReads = engine.readListings.mock.calls.length;
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(
    engine.readListings.mock.calls
      .slice(completedReads)
      .flatMap(([input]) => input.cards),
  ).toEqual([]);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  expect(
    createSearchSourcesStore(store)
      .list({})
      .rows.every((source) => source.seen === 1 && source.unrelated === 1),
  ).toBe(true);
  expect(runner.status().search?.alreadySaved).toBe(1);
});

test("a chronological board skips dated older cards before screening/fit, while Any includes them and restores legacy age-hidden rows", async () => {
  const { runner, store, engine } = setup();
  const oldIso = "2026-08-01T00:00:00Z";
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [
        { ...card(target.id), postedAt: oldIso },
        card(target.id, "Nurse"),
      ],
      pagesRead: 1,
      complete: true,
      notes: ["All observed pages covered."],
    }),
  );
  await runner.start({ postedWithin: "week" });
  await finished(runner);
  expect(engine.readListings).not.toHaveBeenCalled();
  expect(engine.fitJobs).not.toHaveBeenCalled();
  expect(runner.status().search?.scored).toBe(0);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(0);

  // Legacy age_retention rows from earlier builds still restore when widened to Any.
  const { hidden } = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...found(card("legacy")),
        url: "https://legacy.example/jobs/old",
        company: "Legacy Employer",
        hideOwner: "age_retention",
        hiddenReason:
          "Posted more than 7 days ago; this search kept newer listings. You can show it again.",
      },
    ],
  });
  expect(hidden).toHaveLength(1);

  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(store.getJob(hidden[0]!)?.stage).toBe("found");
  expect(store.getJob(hidden[0]!)?.stageNote).toBeNull();
  expect(store.getJob(hidden[0]!)?.fitScore).toBe(82);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
});

test.each(["week", "month"] as const)(
  "%s keeps open live jobs whose older postedAt appears on detail read instead of auto-hiding them",
  async (postedWithin) => {
    const { runner, store, engine } = setup();
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((entry) => ({
          ...found(entry),
          company: `Synthetic employer ${entry.sourceId}`,
          postedAt: entry.sourceId === "one" ? "2026-08-01T00:00:00Z" : null,
        })),
        failures: [],
      }),
    );
    await runner.start({ postedWithin });
    await finished(runner);
    const judged = engine.fitJobs.mock.calls.flatMap(([input]) => input.jobs);
    expect(judged).toHaveLength(2);
    expect(store.stageCounts()).toMatchObject({ found: 2, hidden: 0 });
    expect(runner.status().search?.scored).toBe(2);
    const datedRow = store
      .listJobs({ stage: "found" })
      .rows.find((row) => row.company === "Synthetic employer one")!;
    expect(store.getJob(datedRow.id)?.postedAt).toBe(
      "2026-08-01T00:00:00.000Z",
    );
  },
);

test("Month includes a three-week-old dated card that Week excludes on a chronological board", async () => {
  const { runner, engine } = setup();
  const threeWeeksAgo = new Date(Date.now() - 21 * 86_400_000).toISOString();
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [{ ...card(target.id), postedAt: threeWeeksAgo }],
      pagesRead: 1,
      complete: true,
      notes: ["All observed pages covered."],
    }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((entry) => ({
        ...found(entry),
        company: `Synthetic employer ${entry.sourceId}`,
        postedAt: threeWeeksAgo,
      })),
      failures: [],
    }),
  );
  await runner.start({ postedWithin: "week" });
  await finished(runner);
  expect(engine.fitJobs).not.toHaveBeenCalled();

  await runner.start({ postedWithin: "month" });
  await finished(runner);
  expect(
    engine.fitJobs.mock.calls.flatMap(([input]) => input.jobs),
  ).toHaveLength(2);
});

test("stop ends the search promptly and ignores a source that completes afterwards", async () => {
  const { runner, engine, store } = setup();
  const pending =
    deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
  engine.collectSource.mockImplementation(() => pending.promise);
  const record = await runner.start({ postedWithin: "any" });
  expect(record.state).toBe("running");
  runner.stop();
  expect(runner.status().search?.state).toBe("stopped");
  for (const row of createSearchSourcesStore(store).list({}).rows) {
    expect(row.state).toBe("stopped");
    expect(row.phase).toBeNull();
    expect(row.message).toContain("Continue unfinished sites");
  }
  pending.resolve({
    cards: [card("one")],
    complete: true,
    pagesRead: 1,
    notes: [],
  });
  await Promise.resolve();
  expect(store.stageCounts().found).toBe(0);
  expect(engine.fitJobs).not.toHaveBeenCalled();
});

test("recovery shares the live fit queue rather than judging a job twice", async () => {
  const { runner, engine, store } = setup();
  const started = deferred<void>(),
    fit = deferred<Awaited<ReturnType<JobSearchEngine["fitJobs"]>>>();
  engine.fitJobs.mockImplementation(() => {
    started.resolve();
    return fit.promise;
  });
  await runner.start({ postedWithin: "any" });
  await started.promise;
  const recovery = runner.scoreUnscored();
  const id = store.listJobs({ stage: "found" }).rows[0]!.id;
  fit.resolve([{ id, score: 82, summary: "Relevant", reasons: [], gaps: [] }]);
  await recovery;
  await finished(runner);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
});

test("HTTP jobs stream while a browser site is waiting; retry rechecks only its site and keeps one access ticket", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store);
  sites.add({
    text: "https://locked.example/jobs\nhttps://readable.example/jobs",
  });
  context.sources = sites.enabled().map(jobSiteTarget);
  const held =
    deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
  let unlocked = false;
  engine.collectSource.mockImplementation(async ({ target, lane }) => {
    if (target.id === "1" && !unlocked)
      return lane === "http"
        ? {
            cards: [],
            pagesRead: 1,
            complete: false,
            requiresBrowser: true,
            notes: [],
          }
        : {
            cards: [],
            pagesRead: 1,
            complete: false,
            needsYou: true,
            blockedBy: "sign_in",
            notes: ["Sign in."],
          };
    if (target.id === "2" && lane === "browser") return held.promise;
    if (target.id === "2")
      return {
        cards: [card("2")],
        pagesRead: 1,
        complete: false,
        requiresBrowser: true,
        notes: [],
      };
    return {
      cards: [card(target.id)],
      pagesRead: 1,
      complete: true,
      notes: [],
    };
  });
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() => expect(store.stageCounts().found).toBe(1), {
    timeout: 10000,
  });
  await runner.scoreUnscored();
  expect(runner.status().search?.state).toBe("running");
  expect(store.listJobs({ stage: "found" }).rows[0]?.fitScore).toBe(82);
  expect(access.pending(1)).toBe(true);
  const before = engine.collectSource.mock.calls.filter(
    ([input]) => input.target.id === "2",
  ).length;
  unlocked = true;
  sites.update({ id: 1, enabled: false });
  await runner.retrySource(1);
  await vi.waitFor(() => expect(access.pending(1)).toBe(false), {
    timeout: 10000,
  });
  expect(
    engine.collectSource.mock.calls.filter(
      ([input]) => input.target.id === "2",
    ),
  ).toHaveLength(before);
  expect(sites.get(1)?.enabled).toBe(false);
  held.resolve({ cards: [], pagesRead: 1, complete: true, notes: [] });
  await finished(runner);
  expect(runner.status().search?.sourcesTotal).toBe(2);
  expect(runner.status().search?.sourcesDone).toBe(2);
  expect(store.sql("SELECT count(*) AS n FROM needs_you").get()).toMatchObject({
    n: 1,
  });
});

test("an explicit Assistant batch visits only its three sites and never falls back to all after Undo", async () => {
  const { runner, store, engine, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://unrelated.example.test/jobs" });
  const batch = sites.batchManage({
    action: "add",
    sources: ["alpha", "beta", "gamma", "unrelated"].map((name) => ({
      url: `https://${name}.example.test/jobs`,
    })),
  });
  const undo = sites.takeUndo();
  const ids = batch.added.map((site) => site.id);
  expect(ids).toHaveLength(3);
  context.sources = sites.enabled().map(jobSiteTarget);
  await runner.start({ sites: { ids }, postedWithin: "any" });
  const result = await finished(runner);
  expect(result.search).toMatchObject({ sourcesDone: 3, sourcesTotal: 3 });
  expect(
    engine.collectSource.mock.calls.map(([{ target }]) => target.id).sort(),
  ).toEqual(ids.map(String).sort());
  expect(sites.enabled()).toHaveLength(4);
  const filter = {
    stage: "found" as const,
    review: "all" as const,
    sourceIds: ids.map(String),
  };
  const saved = store.countJobs(filter);
  expect(saved).toBeGreaterThan(0);
  expect(sites.undo(undo.undoId!).changed).toBe(3);
  expect(store.countJobs(filter)).toBe(saved);
  context.sources = sites.enabled().map(jobSiteTarget);
  expect(context.sources).toHaveLength(1);
  engine.collectSource.mockClear();
  for (const selection of [ids, []]) {
    await runner.start({ sites: { ids: selection }, postedWithin: "any" });
    await finished(runner);
    expect(engine.collectSource).not.toHaveBeenCalled();
  }
});

// This exercises two full SQLite searches under the same worker load as the
// rest of the suite. The assertions are about bounded progress and reuse.
test("900 sites have compact progress and paged results; a repeat does not reread or refit saved jobs", { timeout: 30_000 }, async () => {
  const { runner, store, engine, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({
    text: Array.from(
      { length: 900 },
      (_, i) => `https://boards.example/site-${i}/`,
    ).join("\n"),
  });
  context.sources = sites.enabled().map(jobSiteTarget);
  let largest = 0;
  const off = runner.onStatus((status) => {
    largest = Math.max(largest, status.sources.length);
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(runner.status().search).toMatchObject({
    sourcesTotal: 900,
    sourcesDone: 900,
  });
  expect(largest).toBeLessThanOrEqual(3);
  expect(createSearchSourcesStore(store).list({ limit: 25 })).toMatchObject({
    total: 900,
  });
  expect(createSearchSourcesStore(store).list({ limit: 25 }).rows).toHaveLength(
    25,
  );
  const before = engine.fitJobs.mock.calls.length;
  engine.readListings.mockClear();
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  off();
  expect(engine.fitJobs).toHaveBeenCalledTimes(before);
  expect(
    engine.readListings.mock.calls.every(([input]) => input.cards.length === 0),
  ).toBe(true);
});

test("a closed related vacancy is saved hidden with its full text and no fit spend; a known card can retire an open Found row", async () => {
  const { runner, engine, store } = setup();
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((card) => ({
        ...found(card),
        hiddenReason:
          "Closed: this vacancy is no longer accepting applications.",
      })),
      failures: [],
    }),
  );
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(store.stageCounts().found).toBe(0);
  expect(store.stageCounts().hidden).toBe(1);
  expect(engine.fitJobs).not.toHaveBeenCalled();
  const hidden = store.listJobs({ stage: "hidden" }).rows[0]!;
  expect(store.getJob(hidden.id)?.description).toContain(
    "Full published listing",
  );
  store.moveJobs({ selection: { ids: [hidden.id] }, to: "found" });
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [{ ...card(target.id), closed: true }],
      complete: true,
      pagesRead: 1,
      notes: [],
    }),
  );
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(store.getJob(hidden.id)?.stage).toBe("hidden");
  expect(store.getJob(hidden.id)?.stageNote).toMatch(/^Closed:/);
});

test.each(["incomplete", "browser error", "listing error"])(
  "%s without an access wall never creates a sign-in ticket",
  async (kind) => {
    const { runner, engine, store, context } = setup(),
      sites = createJobSitesStore(store);
    sites.add({ text: "https://readable.example/source" });
    context.sources = sites.enabled().map(jobSiteTarget);
    engine.collectSource.mockImplementation(({ target, lane }) => {
      if (kind === "listing error")
        return Promise.resolve({
          cards: [card(target.id)],
          pagesRead: 1,
          complete: true,
          notes: [],
        });
      if (lane === "http")
        return Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: false,
          requiresBrowser: true,
          notes: [],
        });
      if (kind === "browser error")
        return Promise.reject(new Error("The page could not be read"));
      return Promise.resolve({
        cards: [],
        pagesRead: 1,
        complete: false,
        notes: ["No listings found."],
      });
    });
    if (kind === "listing error")
      engine.readListings.mockImplementation(({ cards, lane }) =>
        lane === "browser"
          ? Promise.reject(new Error("The listing could not be read"))
          : Promise.resolve({
              jobs: [],
              failures: cards.map((card) => ({
                url: card.url,
                reason: "Needs rendering",
                requiresBrowser: true,
              })),
            }),
      );
    await runner.start({ postedWithin: "any" });
    await finished(runner);
    expect(createSourceAccessStore(store).pending(1)).toBe(false);
    expect(
      (store.sql("SELECT count(*) AS n FROM needs_you").get() as { n: number })
        .n,
    ).toBe(0);
    expect(sites.get(1)?.health).not.toBe("needs_sign_in");
    expect(sites.get(1)?.signInState).not.toBe("required");
  },
);

test("a site's screening failure stays visible without stopping successful sites or marking failed cards seen", async () => {
  const { runner, engine, store } = setup();
  engine.screenCards.mockImplementation(({ cards }) =>
    Promise.resolve({
      related: cards.filter(
        (row) => row.sourceId === "one" && row.title !== "Nurse",
      ),
      seen: [],
      skipped: 0,
      failed: cards
        .filter((row) => row.sourceId === "two")
        .map((row) => ({ url: row.url, reason: "Incomplete screen response" })),
    }),
  );
  await runner.start({ postedWithin: "any" });
  const status = await finished(runner);
  expect(status.search?.state).toBe("done");
  expect(store.listJobs({ stage: "found" }).total).toBe(1);
  const failed = createSearchSourcesStore(store)
    .list({})
    .rows.find((row) => row.sourceId === "two");
  expect(failed?.state).toBe("partial");
  expect(failed?.seen).toBe(0);
  expect(failed?.failedReads).toBe(2);
});

test("an HTTP access refusal followed by our browser error is a retryable error, not a question for the person", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://blocked.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  engine.collectSource.mockImplementation(({ lane }) =>
    lane === "http"
      ? Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: false,
          requiresBrowser: true,
          accessBlocked: true,
          notes: ["HTTP 403"],
        })
      : Promise.reject(Error("Browser access blocked")),
  );
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(createSourceAccessStore(store).pending(1)).toBe(false);
  expect(
    (store.sql("SELECT count(*) AS n FROM needs_you").get() as { n: number }).n,
  ).toBe(0);
  expect(createSearchSourcesStore(store).list({}).rows[0]?.state).toBe(
    "failed",
  );
});

test("an entirely unreadable source set finishes as failed with its per-site reasons", async () => {
  const { runner, engine, store } = setup();
  engine.collectSource.mockRejectedValue(Error("The source could not be read"));
  await runner.start({});
  const status = await finished(runner);
  expect(status.search?.state).toBe("failed");
  expect(status.search?.added).toBe(0);
  expect(status.search?.error).toContain("2 sites could not be read");
  expect(status.progress?.failed).toBe(2);
  expect(
    createSearchSourcesStore(store).list({ state: "failed" }).rows,
  ).toHaveLength(2);
});

test.each(["mixed", "sign-in only", "one failed", "one readable"])(
  "%s sources distinguish an unreadable search from a successfully read empty board",
  async (kind) => {
    const { runner, engine, store, context } = setup();
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://failed.example/\nhttps://sign-in.example/" });
    context.sources = sites
      .enabled()
      .map(jobSiteTarget)
      .slice(0, kind === "one failed" ? 1 : 2);
    engine.collectSource.mockImplementation(({ target }) => {
      if (kind === "one readable" && target.id === "2")
        return Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: true,
          notes: ["No open jobs"],
        });
      if (kind === "sign-in only" || target.id === "2")
        return Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: false,
          needsYou: true,
          blockedBy: "sign_in",
          notes: ["Sign in to view jobs"],
        });
      return Promise.reject(Error("The site could not be reached"));
    });
    await runner.start({});
    const status = await finished(runner);
    expect(status.search?.state).toBe(
      kind === "one readable" ? "done" : "failed",
    );
    if (kind === "one failed")
      expect(status.search?.error).toContain("1 site could not be read.");
    if (kind === "mixed") {
      expect(status.search?.error).toContain("2 sites could not be read.");
      expect(status.search?.error).toContain(
        "1 site needs sign-in in Needs you.",
      );
      expect(status.progress).toMatchObject({ failed: 1, needsYou: 1 });
    }
    if (kind === "sign-in only")
      expect(status.progress).toMatchObject({ failed: 0, needsYou: 2 });
  },
);

test("a source timeout explains retry without creating a sign-in ticket", async () => {
  const { runner, engine, store } = setup();
  engine.collectSource.mockRejectedValue(
    Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    }),
  );
  await runner.start({});
  const status = await finished(runner);
  expect(status.search?.state).toBe("failed");
  expect(status.progress).toMatchObject({ failed: 2, needsYou: 0 });
  for (const row of createSearchSourcesStore(store).list({}).rows)
    expect(row.message).toContain("The page or model stopped responding");
  expect(store.sql("SELECT count(*) AS n FROM source_needs_you").get()?.n).toBe(
    0,
  );
});

function numberedCards(
  sourceId: string,
  count: number,
  title = "Nurse",
  offset = 0,
) {
  return Array.from({ length: count }, (_, index) => ({
    ...card(sourceId, title),
    url: `https://${sourceId}.example/jobs/${offset + index}`,
    cardFingerprint: `${sourceId}:${title}:${offset + index}`,
  }));
}

test.each(["pages", "one large inventory"])(
  "Quick reads the full unrelated board: %s",
  async (kind) => {
    const { runner, engine, context, store } = setup();
    context.sources = context.sources.slice(0, 1);
    let pages = 0;
    engine.collectSource.mockImplementation(
      async ({ target, signal, onCards }) => {
        if (kind === "one large inventory")
          return {
            cards: numberedCards(target.id, 1274),
            complete: true,
            pagesRead: 1,
            notes: [],
          };
        const cards: ListingCard[] = [];
        for (let page = 0; page < 51; page++) {
          signal.throwIfAborted();
          pages++;
          const next = numberedCards(target.id, 25, "Nurse", page * 25);
          cards.push(...next);
          await onCards?.(next);
        }
        return { cards, complete: true, pagesRead: pages, notes: [] };
      },
    );
    await runner.start({ depth: "quick" });
    const status = await finished(runner);
    expect(status.search).toMatchObject({
      state: "done",
      sourcesDone: 1,
      found: 0,
    });
    expect(engine.collectSource).toHaveBeenCalledTimes(1);
    expect(
      engine.screenCards.mock.calls.flatMap(([input]) => input.cards),
    ).toHaveLength(kind === "pages" ? 1275 : 1274);
    const source = createSearchSourcesStore(store).list({}).rows[0]!;
    expect(source).toMatchObject({
      state: "done",
      cards: kind === "pages" ? 1275 : 1274,
      unrelated: kind === "pages" ? 1275 : 1274,
    });
    expect(source.message).not.toContain(
      "100 listings in a row that don't match your profile",
    );
    expect(status.progress).toMatchObject({ partial: 0, failed: 0 });
    expect(engine.fitJobs).not.toHaveBeenCalled();
    if (kind === "pages") expect(pages).toBe(51);
  },
);

test("related work resets the unrelated run; Quick does not stop a mixed board early", async () => {
  const { runner, engine, context, store } = setup();
  context.sources = context.sources.slice(0, 1);
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [
        ...numberedCards(target.id, 99),
        ...numberedCards(target.id, 1, "Backend Engineer", 99),
        ...numberedCards(target.id, 99, "Nurse", 100),
        ...numberedCards(target.id, 1, "Backend Engineer", 199),
        ...numberedCards(target.id, 50, "Nurse", 200),
      ],
      complete: true,
      pagesRead: 5,
      notes: [],
    }),
  );
  await runner.start({ depth: "quick", postedWithin: "any" });
  await finished(runner);
  expect(createSearchSourcesStore(store).list({}).rows[0]).toMatchObject({
    state: "done",
    cards: 250,
    related: 2,
    unrelated: 248,
  });
  expect(engine.fitJobs).toHaveBeenCalled();
});

test("Thorough can reach a related listing after 1274 unrelated cards", async () => {
  const { runner, engine, context, store } = setup();
  context.sources = context.sources.slice(0, 1);
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [
        ...numberedCards(target.id, 1274),
        ...numberedCards(target.id, 1, "Backend Engineer", 1274),
      ],
      complete: true,
      pagesRead: 51,
      notes: [],
    }),
  );
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  expect(createSearchSourcesStore(store).list({}).rows[0]).toMatchObject({
    state: "done",
    cards: 1275,
    related: 1,
    unrelated: 1274,
  });
  expect(engine.fitJobs).toHaveBeenCalled();
});

test("Quick has no listing cap: a board that keeps paying off is read whole", async () => {
  const { runner, engine, context, store } = setup();
  context.sources = context.sources.slice(0, 1);
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: numberedCards(target.id, 400, "Backend Engineer"),
      complete: true,
      pagesRead: 1,
      notes: [],
    }),
  );
  await runner.start({ depth: "quick", postedWithin: "any" });
  await finished(runner);
  expect(createSearchSourcesStore(store).list({}).rows[0]).toMatchObject({
    state: "done",
    cards: 400,
    related: 400,
  });
});

test("B2 failed source continuation survives runner restart and reuses saved details", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://complete.example/jobs" });
  sites.add({ text: "https://interrupted.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const last = context.sources[1]!.id;
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((row) => ({
        ...found(row),
        company: `Employer ${row.sourceId}`,
        sourceJobId: row.url.split("/").at(-1)!,
      })),
      failures: [],
    }),
  );
  let recover = false;
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [
        card(target.id),
        ...(recover && target.id === last
          ? [
              {
                ...card(target.id),
                url: `https://${target.id}.example/jobs/two`,
                sourceJobId: "two",
                title: "Backend Engineer II",
              },
            ]
          : []),
      ],
      complete: recover || target.id !== last,
      pagesRead: 1,
      notes:
        target.id === last && !recover
          ? ["The next results page could not be read."]
          : [],
    }),
  );
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
  const rows = createSearchSourcesStore(store).list({}).rows;
  expect(rows.find((row) => row.sourceId === last)?.state).toBe("partial");
  const completedReads = engine.readListings.mock.calls.length;
  recover = true;
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await restarted.keepReading();
  await finished(restarted);
  expect(
    engine.collectSource.mock.calls.slice(2).map(([input]) => input.target.id),
  ).toEqual([last]);
  expect(
    engine.readListings.mock.calls
      .slice(completedReads)
      .flatMap(([input]) => input.cards)
      .map((row) => row.url),
  ).toEqual([`https://${last}.example/jobs/two`]);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(3);
});

test("B2 stop preserves early results and continuation only restarts the unfinished site", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://complete.example/jobs" });
  sites.add({ text: "https://pending.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const last = context.sources[1]!.id;
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((row) => ({
        ...found(row),
        company: `Employer ${row.sourceId}`,
      })),
      failures: [],
    }),
  );
  const pending =
    deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
  engine.collectSource.mockImplementation(({ target }) =>
    target.id === last
      ? pending.promise
      : Promise.resolve({
          cards: [card(target.id)],
          complete: true,
          pagesRead: 1,
          notes: [],
        }),
  );
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await vi.waitFor(() =>
    expect(
      createSearchSourcesStore(store)
        .list({})
        .rows.some((row) => row.state === "done"),
    ).toBe(true),
  );
  runner.stop();
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
  pending.resolve({ cards: [], complete: false, pagesRead: 0, notes: [] });
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [card(target.id)],
      complete: true,
      pagesRead: 1,
      notes: [],
    }),
  );
  await runner.keepReading();
  await finished(runner);
  expect(
    engine.collectSource.mock.calls.slice(2).map(([input]) => input.target.id),
  ).toEqual([last]);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
});

test("Quick completes a sparse board and keeps the next search's choices", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://partial.example/source" });
  context.sources = sites.enabled().map(jobSiteTarget);
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [
        ...numberedCards(target.id, 150),
        ...numberedCards(target.id, 1, "Backend Engineer", 150),
      ],
      complete: true,
      pagesRead: 7,
      notes: [],
    }),
  );
  await runner.start({ depth: "quick", postedWithin: "any" });
  const quick = await finished(runner);
  expect(quick.progress?.partial).toBe(0);
  const full = quick;
  expect(full.search).toMatchObject({
    state: "done",
    sourcesTotal: 1,
    settings: { depth: "quick", sites: { all: true, except: [] } },
  });
  expect(full.progress?.partial).toBe(0);
  expect(createSearchSourcesStore(store).list({}).rows[0]).toMatchObject({
    state: "done",
    related: 1,
  });
  await expect(runner.keepReading()).rejects.toThrow("more to read");
});

test("Quick leaves active HTTP collection and accepted listing reads running beyond the old timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { runner, engine, context, store } = setup();
    context.sources = context.sources.slice(0, 1);
    let collectionSignal: AbortSignal | undefined;
    let readSignal: AbortSignal | undefined;
    const collection =
      deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
    const pending =
      deferred<Awaited<ReturnType<JobSearchEngine["readListings"]>>>();
    engine.readListings.mockImplementation(({ signal }) => {
      readSignal = signal;
      return pending.promise;
    });
    engine.collectSource.mockImplementation(async (input) => {
      collectionSignal = input.signal;
      await input.onCards?.([card(input.target.id)]);
      return collection.promise;
    });
    await runner.start({ depth: "quick", postedWithin: "any" });
    await vi.advanceTimersByTimeAsync(180001);
    expect(collectionSignal?.aborted).toBe(false);
    expect(readSignal?.aborted).toBe(false);
    collection.resolve({
      cards: [],
      complete: true,
      pagesRead: 1,
      notes: ["All pages read"],
    });
    pending.resolve({
      jobs: [found(card(context.sources[0]!.id))],
      failures: [],
    });
    await vi.runAllTimersAsync();
    expect(runner.status().search).toMatchObject({ state: "done", scored: 1 });
    expect(
      createSearchSourcesStore(store).list({}).rows[0]?.message,
    ).not.toContain("time limit");
  } finally {
    vi.useRealTimers();
  }
});

test("active browser navigation is not cancelled at the old source deadline, while Stop still cancels it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { runner, engine, context } = setup();
    context.sources = context.sources.slice(0, 1);
    let readSignal: AbortSignal | undefined;
    engine.collectSource.mockImplementation((input) => {
      if (input.lane === "http")
        return Promise.resolve({
          cards: [],
          complete: false,
          requiresBrowser: true,
          pagesRead: 1,
          notes: [],
        });
      readSignal = input.signal;
      return new Promise(() => {});
    });
    await runner.start({ depth: "quick" });
    await vi.advanceTimersByTimeAsync(45001);
    expect(readSignal).toBeDefined();
    expect(readSignal?.aborted).toBe(false);
    runner.stop();
    expect(readSignal?.aborted).toBe(true);
    expect(runner.status().search?.state).toBe("stopped");
  } finally {
    vi.useRealTimers();
  }
});

test("material profile changes defer found jobs until viewed and refresh shortlisted jobs; phone edits reuse fit", async () => {
  const { runner, context, engine, store } = setup();
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const before = store.listJobs({ stage: "found" }).rows[0]!;
  const fingerprint = store.getJob(before.id)?.fit?.inputFingerprint;
  expect(fingerprint).toBeTruthy();
  context.profile.phone = "+49 555 1234";
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  context.profile.workEligibility.authorizedWorkCountries = ["Germany"];
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(runner.status().search?.added).toBe(0);
  // Unviewed found jobs stay view-deferred (fit_stale=4) without triggering a full-catalog sweep.
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  expect(store.unscoredJobIds(10)).toEqual([]);
  // Viewing the found job promotes only it and refreshes its fit with the new profile.
  runner.prioritizeFit([before.id]);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  expect(store.getJob(before.id)?.fit?.inputFingerprint).not.toBe(fingerprint);
});

test("a search note judges only that search's new jobs, not the saved ones", async () => {
  const { runner, context, engine, store } = setup();
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const before = store.listJobs({ stage: "found" }).rows[0]!;
  const fit = store.getJob(before.id)?.fit;
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  await runner.start({ postedWithin: "any", note: "Only pastry chef roles" });
  await finished(runner);
  expect(runner.status().search?.added).toBe(0);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  expect(store.getJob(before.id)?.fitStale).toBe(false);
  expect(store.getJob(before.id)?.fit).toEqual(fit);
  // A later profile change re-checks when viewed (or shortlisted) without the old search's note.
  context.profile.workEligibility.authorizedWorkCountries = ["Germany"];
  runner.prioritizeFit([before.id]);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  expect(engine.fitJobs.mock.calls[1]?.[0]).not.toHaveProperty("request");
});

test("rapid eligibility edits fence superseded results and preserve the old score", async () => {
  const { runner, context, engine, store } = setup();
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const row = store.listJobs({ stage: "found" }).rows[0]!;
  const pending = deferred<JobFitUpdate[]>();
  engine.fitJobs.mockImplementationOnce(() => pending.promise);
  context.profile.workEligibility.authorizedWorkCountries = ["Germany"];
  runner.prioritizeFit([row.id]);
  const run = runner.scoreUnscored();
  await vi.waitFor(() => expect(engine.fitJobs).toHaveBeenCalledTimes(2));
  expect(runner.status().fitRechecking).toBe(1);
  expect(store.getJob(row.id)?.fitScore).toBe(82);
  context.profile.workEligibility.authorizedWorkCountries = ["Canada"];
  pending.resolve([
    { id: row.id, score: 99, summary: "Superseded", reasons: [], gaps: [] },
  ]);
  await run;
  expect(store.getJob(row.id)?.fitScore).toBe(82);
  expect(store.getJob(row.id)?.fitStale).toBe(true);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(3);
  expect(store.getJob(row.id)?.fitStale).toBe(false);
});

function seedBacklog(store: JobStore, count: number, description: string) {
  return store.saveFoundJobs({
    searchId: "seed",
    jobs: Array.from({ length: count }, (_, n) => ({
      ...found(card("seed")),
      title: `Backend Engineer ${n}`,
      sourceJobId: String(n),
      url: `https://seed.example/backlog-${n}`,
      description,
    })),
  }).added;
}

test("Fit reads confirmed sends and Apply skips across employer suffixes", async () => {
  const { runner, store, engine } = setup();
  await runner.scoreUnscored();
  const [sent, skipped, uncertain, capped, fresh] = store.saveFoundJobs({
    searchId: "seed",
    jobs: [
      "Café Research Services GmbH",
      "CAFE-RESEARCH UK",
      "Cafe Research LLC",
      "Cafe Research",
      "New Studio",
    ].map((company, index) => ({
      ...found(card("seed")),
      company,
      title: `Backend Engineer ${index}`,
      sourceJobId: String(index),
      url: `https://seed.example/company-history-${index}`,
    })),
  }).added as [number, number, number, number, number];
  store.setStage([sent], "applied");
  store.setStage([skipped, uncertain], "resume");
  store.setFit(
    [sent, skipped, uncertain].map((id) => ({
      id,
      score: 75,
      summary: "Previously judged",
      reasons: [],
      gaps: [],
    })),
  );
  const timestamp = Date.parse(now);
  const insert = store.sql(
    `INSERT INTO applications (job_id,mode,state,attempt,queued_at,updated_at,submitted_at)
     VALUES (?,'confirm_before_submit',?,1,?,?,?) RETURNING id`,
  );
  insert.get(sent, "submitted", timestamp, timestamp, timestamp);
  insert.get(uncertain, "uncertain", timestamp, timestamp, null);
  const skippedRow = insert.get(
    skipped,
    "needs_you",
    timestamp,
    timestamp,
    null,
  ) as { id: number };
  const applications = createApplicationStore(store);
  const reason = "The employer allows one application every 90 days.";
  const historyPosting = (id: number) => {
    const { company, title, url, applyUrl } = store.getJob(id)!;
    return { company, title, url, applyUrl };
  };
  const priorSends = [
    { ...historyPosting(sent), submittedAt: new Date(timestamp).toISOString() },
  ];
  const recordedOutcomes = [
    {
      ...historyPosting(uncertain),
      state: "uncertain",
      updatedAt: new Date(timestamp).toISOString(),
    },
  ];

  engine.fitJobs.mockImplementationOnce(({ jobs }) => {
    expect(
      jobs.find(({ id }) => id === capped)?.companyApplicationHistory,
    ).toEqual({
      priorSends,
      priorStops: [],
      recordedOutcomes,
    });
    expect(jobs.find(({ id }) => id === fresh)).not.toHaveProperty(
      "companyApplicationHistory",
    );
    expect(applications.skip(skippedRow.id, 1, reason)).toBe(true);
    return Promise.resolve(
      jobs.map(({ id }) => ({
        id,
        score: 82,
        summary: "Matches API work",
        reasons: [],
        gaps: [],
      })),
    );
  });

  const affected = [capped];
  engine.fitJobs.mockImplementation(({ jobs }) => {
    expect(affected).toEqual(expect.arrayContaining(jobs.map(({ id }) => id)));
    for (const job of jobs)
      expect(job.companyApplicationHistory).toEqual({
        priorSends,
        priorStops: [
          {
            ...historyPosting(skipped),
            updatedAt: applications.getApplication(skippedRow.id)?.updatedAt,
            reason,
            disposition: "skipped",
          },
        ],
        recordedOutcomes,
      });
    return Promise.resolve(
      jobs.map(({ id }) => ({
        id,
        score: 27,
        summary:
          "Your API experience fits, but the company's limit is exhausted.",
        short: "API fit; company cap reached",
        reasons: [],
        gaps: [],
      })),
    );
  });
  // Initial pass scores fresh + capped; mid-batch skip updates employer history so
  // unscored `capped` re-scores cleanly with the new stop reason while applied/resume
  // open-app rows (sent, skipped, uncertain) remain locked at their prior scores.
  expect(await runner.scoreUnscored()).toBe(2);
  const rechecks = engine.fitJobs.mock.calls.slice(1).map(([input]) => input);
  expect(rechecks[0]).toMatchObject({
    prefixWarm: false,
    jobs: [expect.anything()],
  });
  expect(rechecks.flatMap(({ jobs }) => jobs.map(({ id }) => id))).toEqual(
    affected,
  );
  expect(store.getJob(fresh)?.fitScore).toBe(82);
  expect(store.getJob(sent)?.fitStale).toBe(false);
  expect(store.getJob(skipped)).toMatchObject({ fitScore: 75, fitStale: false });
  expect(store.getJob(uncertain)).toMatchObject({
    fitScore: 75,
    fitStale: false,
  });
  expect(store.getJob(capped)).toMatchObject({
    fitScore: 27,
    fitShort: "API fit; company cap reached",
    fitStale: false,
  });
});

const LONG_LISTING = "Complete listing requirements. ".repeat(500);

test.each(["finish", "stop", "suspend"] as const)(
  "Apply history wakes a warm Fit queue immediately, with sent requests following %s",
  async (outcome) => {
    const { runner, store, engine } = setup();
    const [approved, relatedOne, relatedTwo] = seedBacklog(
      store,
      3,
      LONG_LISTING,
    ) as [number, number, number];
    await runner.scoreUnscored();
    store.setStage([approved], "shortlisted");
    approveOriginalResumesForTests(store, [approved]);
    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: [approved] } });
    const attempt = applications.claimNext()!;
    applications.block(attempt.id, attempt.attempt, "");
    const [unrelated] = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...found(card("unrelated")), company: "Other Employer" }],
    }).added;
    engine.fitJobs.mockClear();
    const model = scriptedFit(engine);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pass = runner.scoreUnscored();
      await vi.advanceTimersByTimeAsync(0);
      expect(model.open.map(({ ids }) => ids)).toEqual([[unrelated]]);

      const reason = "Employer application cap reached.";
      // Mark the two related `found` siblings priority-ready (e.g. viewed/edited) right
      // before `applications.skip` emits `application_fit` while `approved` stays locked in `resume`.
      store
        .sql("UPDATE jobs SET fit_stale = 1 WHERE id IN (?, ?)")
        .run(relatedOne, relatedTwo);
      expect(applications.skip(attempt.id, attempt.attempt, reason)).toBe(true);
      expect(store.getJob(approved)).toMatchObject({
        stage: "resume",
        fitStale: false,
      });
      expect(store.getJob(relatedOne)?.fitStale).toBe(true);
      expect(store.getJob(relatedTwo)?.fitStale).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(model.open.map(({ ids }) => ids)).toEqual([
        [unrelated],
        [relatedOne],
      ]);
      expect(engine.fitJobs.mock.lastCall?.[0]).toMatchObject({
        prefixWarm: false,
        jobs: [
          {
            id: relatedOne,
            companyApplicationHistory: { priorStops: [{ reason }] },
          },
        ],
      });

      model.answerAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(model.open.map(({ ids }) => ids)).toEqual([[relatedTwo]]);
      expect(engine.fitJobs.mock.lastCall?.[0]).toMatchObject({
        prefixWarm: true,
        jobs: [
          {
            id: relatedTwo,
            companyApplicationHistory: { priorStops: [{ reason }] },
          },
        ],
      });

      if (outcome !== "finish") runner[outcome]();
      model.answerAll();
      await pass;
      await vi.advanceTimersByTimeAsync(5000);

      if (outcome !== "suspend") {
        for (const id of [relatedOne, relatedTwo])
          expect(store.getJob(id)).toMatchObject({
            fitScore: 70,
            fitStale: false,
          });
      } else {
        expect(runner.status().fitRunning).toBe(false);
        expect(store.getJob(relatedOne)).toMatchObject({
          fitScore: 70,
          fitStale: false,
        });
        expect(store.getJob(relatedTwo)).toMatchObject({
          fitScore: 82,
          fitStale: true,
        });
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

test("Apply promotes a stale employer sibling ahead of an in-progress unscored backlog", async () => {
  const { context, store, engine } = setup();
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    fitRequests: () => 4,
  });
  runners.push(runner);
  const inputs = fitContextFingerprints(context);
  store.syncFitContext(inputs.fingerprint, inputs.scoringFingerprint);
  const backlog = seedBacklog(
    store,
    48 * 6,
    "Build and maintain API services.",
  );
  const [attempted, siblingOne, siblingTwo] = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3].map((number) => ({
      ...found(card("employer")),
      company: "Related Employer",
      title: `Backend Engineer ${number}`,
      url: `https://employer.example/jobs/${number}`,
      sourceJobId: String(number),
    })),
  }).added as [number, number, number];
  store.setFit(
    [attempted, siblingOne, siblingTwo].map((id) => ({
      id,
      score: id === attempted ? 90 : 30,
      summary: "Previous judgment",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage([attempted], "shortlisted");
  approveOriginalResumesForTests(store, [attempted]);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [attempted] } });
  const attempt = applications.claimNext()!;
  applications.block(attempt.id, attempt.attempt, "");
  const model = scriptedFit(engine);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const work = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.open).toHaveLength(1);
    model.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.open).toHaveLength(4);
    expect(model.open.flatMap(({ ids }) => ids)).not.toContain(siblingOne);
    expect(model.open.flatMap(({ ids }) => ids)).not.toContain(siblingTwo);

    const reason = "The employer accepts one application every 90 days.";
    // Mark siblingOne & siblingTwo ready (e.g. viewed/edited) right before skip notifies application_fit.
    store
      .sql("UPDATE jobs SET fit_stale = 1 WHERE id IN (?, ?)")
      .run(siblingOne, siblingTwo);
    expect(applications.skip(attempt.id, attempt.attempt, reason)).toBe(true);
    expect(store.getJob(attempted)?.fitStale).toBe(false);
    expect(store.unscoredJobIds(2).toSorted((a, b) => a - b)).toEqual(
      [siblingOne, siblingTwo].toSorted((a, b) => a - b),
    );
    // Completing one in-flight backlog batch frees a slot for the promoted employer siblings.
    model.open.shift()!.answer();
    await vi.advanceTimersByTimeAsync(0);
    const lead = model.open.at(-1)?.ids ?? [];
    expect(lead).toHaveLength(1);
    expect([siblingOne, siblingTwo]).toContain(lead[0]);
    expect(engine.fitJobs.mock.calls[5]?.[0]).toMatchObject({
      prefixWarm: false,
      jobs: [{ companyApplicationHistory: { priorStops: [{ reason }] } }],
    });
    model.open.pop()!.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.open.at(-1)?.ids).toContain(
      lead[0] === siblingOne ? siblingTwo : siblingOne,
    );
    expect(engine.fitJobs.mock.calls[6]?.[0].prefixWarm).toBe(true);
    model.open.pop()!.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getJob(siblingOne)).toMatchObject({
      fitScore: 70,
      fitStale: false,
    });
    expect(store.getJob(siblingTwo)).toMatchObject({
      fitScore: 70,
      fitStale: false,
    });
    expect(backlog.length).toBeGreaterThan(0);
    runner.stop();
    model.answerAll();
    await work;
  } finally {
    vi.useRealTimers();
  }
});

test("an employer page location fact persists and changes the next fit inputs", async () => {
  const { context, engine, runner, store } = setup();
  const id = seedBacklog(store, 1, "Build and maintain order APIs.")[0]!;
  await runner.scoreUnscored();
  const original = store.getJob(id)!;
  expect(original.fitStale).toBe(false);

  const evidence = {
    pageUrl: "https://employer.example/careers/engineer?session=private#apply",
    quote: "All applicants must be based in Germany.",
  };
  recordEmployerPageLocation(store, id, evidence);
  const saved = store.getJobForFit(id)!;
  expect(saved.location).toBe(original.location);
  expect(saved.description).toBe(original.description);
  expect(saved.facts.employerPageLocation).toEqual({
    pageUrl: "https://employer.example/careers/engineer",
    quote: evidence.quote,
  });
  expect(fitInputFingerprint(fitContextFingerprint(context), saved)).not.toBe(
    fitInputFingerprint(fitContextFingerprint(context), original),
  );

  // A listing read that started before Apply saw the rule keeps that rule.
  createResumeStore(store).saveListing(
    id,
    original.description,
    original.facts,
  );
  engine.fitJobs.mockClear();
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledOnce();
  expect(engine.fitJobs.mock.calls[0]?.[0].jobs[0]?.facts).toEqual(saved.facts);
  recordEmployerPageLocation(store, id, evidence);
  expect(store.getJobForFit(id)).toBeNull();
});

test("a burst of saved profile edits scores the latest inputs, visible and shortlisted jobs first", async () => {
  const { runner, context, engine, store } = setup();
  await runner.scoreUnscored();
  const [high, low, visible, shortlisted, ready] = seedBacklog(
    store,
    5,
    "Complete listing: requires SQL.",
  ) as [number, number, number, number, number];
  store.setFit(
    [high, low, visible, shortlisted, ready].map((id, index) => ({
      id,
      score: [98, 20, 10, 30, 25][index]!,
      summary: "Earlier verdict",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage([shortlisted], "shortlisted");
  store.setStage([ready], "resume");
  const profile = createProfileStore(store);
  const saveHeadline = (headline: string) => {
    context.profile = { ...context.profile, headline };
    profile.patch({ fields: { headline } });
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    saveHeadline("Database engineer");
    await vi.advanceTimersByTimeAsync(4000);
    saveHeadline("Database platform engineer");
    // Startup, a visible row and an explicit retry can arrive mid-edit.
    void runner.scoreUnscored();
    runner.prioritizeFit([high]);
    await vi.advanceTimersByTimeAsync(4000);
    saveHeadline("Database reliability engineer");
    runner.prioritizeFit([visible]);
    const fit = runner.scoreUnscored(true);
    await vi.advanceTimersByTimeAsync(9999);
    expect(engine.fitJobs).not.toHaveBeenCalled();
    expect(store.getJob(visible)?.fitScore).toBe(10);
    await vi.advanceTimersByTimeAsync(1);
    // Profile edit auto-rescores only visible found jobs, locking shortlisted/resume
    // at fit_stale=0 and leaving unviewed found jobs (high, low) view-deferred (fit_stale=4).
    expect(await fit).toBe(1);
    expect(engine.fitJobs).toHaveBeenCalledOnce();
    const request = engine.fitJobs.mock.calls[0]![0];
    expect(request.context.profile.headline).toBe(
      "Database reliability engineer",
    );
    expect(request.jobs.map(({ id }) => id)).toEqual([visible]);
    expect(store.unscoredJobIds(10)).toHaveLength(0);
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(shortlisted),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(ready),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(high),
    ).toEqual({ fit_stale: 4 });
    expect(store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(low)).toEqual(
      { fit_stale: 4 },
    );
    expect(
      store
        .listJobs({ stage: "found" })
        .rows.filter((r) => r.id === high || r.id === low)
        .map((r) => r.fitStale),
    ).toEqual([false, false]);
  } finally {
    vi.useRealTimers();
  }
});

test("one pass scores the whole backlog, visible jobs first, in bounded batches", async () => {
  const { runner, context, engine, store } = setup();
  context.sources = [];
  const ids = seedBacklog(store, 120, LONG_LISTING);
  runner.prioritizeFit([ids.at(-1)!]);
  await runner.scoreUnscored();
  expect(engine.fitJobs.mock.calls[0]?.[0].jobs[0]?.id).toBe(ids.at(-1));
  const sizes = engine.fitJobs.mock.calls.map(([input]) => input.jobs.length);
  // Each request stays within its budget; the pass does not stop early.
  expect(Math.max(...sizes)).toBeLessThan(48);
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(ids.length);
  expect(store.unscoredJobIds(200)).toHaveLength(0);
});

test.each(["matching", "mismatched"] as const)(
  "first fit pass upgrades a %s legacy fingerprint",
  async (legacy) => {
    const { runner, store, context, engine } = setup();
    const currentFingerprint = fitContextFingerprint(context);
    const storedInput = fitContextInput(context);
    if (legacy === "mismatched") storedInput.scorerVersion = 14;
    // A pre-upgrade database has just the one combined fingerprint.
    store
      .sql("INSERT INTO fit_context(id,fingerprint) VALUES (1,?)")
      .run(
        createHash("sha256").update(JSON.stringify(storedInput)).digest("hex"),
      );
    const ids = seedBacklog(store, 5, "Complete listing: requires SQL.");
    const [high, visible, shortlisted, ready, low] = ids;
    store.setFit(
      ids.map((id) => ({
        id,
        score: id === high ? 40 : 39,
        summary: "Earlier verdict",
        reasons: [],
        gaps: [],
      })),
    );
    store.setStage([shortlisted!], "shortlisted");
    store.setStage([ready!], "resume");
    runner.prioritizeFit([visible!]);

    await runner.scoreUnscored();

    const asked = engine.fitJobs.mock.calls.flatMap(([input]) =>
      input.jobs.map(({ id }) => id),
    );
    if (legacy === "matching") {
      expect(engine.fitJobs).not.toHaveBeenCalled();
      expect(ids.map((id) => store.getJob(id)?.fitStale)).toEqual(
        ids.map(() => false),
      );
    } else {
      // Scorer-version bump (v14 -> current) keeps shortlisted/resume locked and
      // leaves found rows (including visible) cached at fit_stale=0 ($0).
      expect(engine.fitJobs).not.toHaveBeenCalled();
      expect(asked).toEqual([]);
      for (const cachedId of [high!, visible!, shortlisted!, ready!, low!]) {
        expect(store.getJob(cachedId)).toMatchObject({
          fitScore: cachedId === high ? 40 : 39,
          fitStale: false,
        });
      }
    }
    expect(store.sql("SELECT * FROM fit_context WHERE id=1").get()).toEqual({
      id: 1,
      fingerprint: currentFingerprint,
      scoring_fingerprint: fitContextFingerprints(context).scoringFingerprint,
    });
    expect(store.unscoredJobIds(10)).toEqual([]);
  },
);

test.each(["legacy", "versioned"] as const)(
  "a scorer bump refreshes shortlisted/resume, unscored, and listing-edited rows while leaving found and hidden cached (%s context)",
  async (keyFormat) => {
    const { runner, context, engine, store } = setup();
    const previousInput = {
      ...fitContextInput(context),
      scorerVersion:
        keyFormat === "legacy" ? 14 : LISTING_FIT_SCORER_VERSION - 1,
    };
    const previousContext = createHash("sha256")
      .update(JSON.stringify(previousInput))
      .digest("hex");
    const { scorerVersion, person, goals } = previousInput;
    const previousScoring =
      keyFormat === "legacy"
        ? createHash("sha256")
            .update(JSON.stringify({ scorerVersion, person, goals }))
            .digest("hex")
        : `${createHash("sha256").update(JSON.stringify({ person, goals })).digest("hex")}:${scorerVersion}`;
    store.syncFitContext(previousContext, previousScoring);
    const ids = seedBacklog(store, 200, "Complete listing: requires SQL.");
    const visible = ids[60]!;
    const listingEdited = ids[61]!;
    const shortlisted = ids[63]!;
    const ready = ids[64]!;
    const applied = ids[65]!;
    const hidden = ids[66]!;
    const closed = ids[67]!;
    const brandNew = ids.at(-1)!;
    store.setFit(
      ids.slice(0, -1).map((id, index) => ({
        id,
        score: index < 60 ? 92 : 39,
        summary: "Earlier model verdict",
        reasons: [],
        gaps: [],
      })),
    );
    store.setStage([shortlisted], "shortlisted");
    store.setStage([ready], "resume");
    store.setStage([applied], "applied");
    store.moveJobs({ selection: { ids: [hidden] }, to: "hidden" });
    store.closeFoundUrls([store.getJob(closed)!.url]);
    // A listing edit already queued one found row (fit_stale=1); scorer bump preserves it.
    store
      .sql("UPDATE job_details SET description=? WHERE job_id=?")
      .run("Updated listing text.", listingEdited);
    runner.prioritizeFit([visible]);
    const asked = () =>
      engine.fitJobs.mock.calls.flatMap(([input]) =>
        input.jobs.map((job) => job.id),
      );
    const sorted = (values: number[]) => values.toSorted((a, b) => a - b);
    await runner.scoreUnscored();
    const order = asked();
    // Scorer bump rescores ONLY genuinely unscored + listing-edited found rows;
    // shortlisted/resume stay locked and all other found/hidden/applied/closed rows stay cached at fit_stale=0 ($0).
    expect(sorted(order)).toEqual(sorted([listingEdited, brandNew]));
    expect(order).not.toContain(shortlisted);
    expect(order).not.toContain(ready);
    expect(order).not.toContain(visible);
    expect(order).not.toContain(applied);
    expect(order).not.toContain(hidden);
    expect(order).not.toContain(closed);
    expect(runner.status()).toMatchObject({ fitChecking: 0, fitRechecking: 0 });
    expect(store.getJob(visible)).toMatchObject({
      fitScore: 39,
      fitSummary: "Earlier model verdict",
      fitStale: false,
    });
    expect(store.getJob(applied)).toMatchObject({
      fitScore: 39,
      fitStale: false,
    });
    expect(store.getJob(hidden)).toMatchObject({
      stage: "hidden",
      fitScore: 39,
      fitStale: false,
    });

    // Scrolling/viewing cached found or hidden rows after a scorer bump costs $0.
    engine.fitJobs.mockClear();
    await runner.scoreUnscored();
    runner.prioritizeFit([hidden, visible]);
    await runner.scoreUnscored();
    expect(engine.fitJobs).not.toHaveBeenCalled();
    expect(store.getJob(hidden)).toMatchObject({
      fitScore: 39,
      fitStale: false,
    });
  },
);

test("a legacy low score waiting for a view is still recovered from disk", async () => {
  const { runner, context, engine, store } = setup();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);
  const [id] = seedBacklog(store, 1, "Complete listing: requires SQL.");
  store.setFit([
    { id: id!, score: 20, summary: "Earlier verdict", reasons: [], gaps: [] },
  ]);
  store.sql("UPDATE jobs SET fit_stale=2 WHERE id=?").run(id!);
  await runner.scoreUnscored();
  expect(engine.fitJobs.mock.calls[0]?.[0].jobs.map((job) => job.id)).toEqual([
    id,
  ]);
  expect(store.getJob(id!)?.fitStale).toBe(false);
});

test("saving a Needs you answer waits for a job view and sends the full answer bank", async () => {
  const { runner, context, engine, store } = setup();
  const applications = createApplicationStore(store);
  const [opened, high, ready, shortlisted, low] = seedBacklog(
    store,
    5,
    "Complete listing: requires SQL.",
  ) as [number, number, number, number, number];
  store.setStage([shortlisted], "shortlisted");
  approveOriginalResumesForTests(store, [ready]);
  applications.applyJobs({ selection: { ids: [ready] } });
  const application = applications.claimNext()!;
  const task = applications.needsYou.request({
    applicationId: application.id,
    attempt: application.attempt,
    kind: "question",
    fieldKey: "notice-period",
    key: "notice-period",
    scope: {},
    prompt: "What is your notice period?",
    input: "text",
    options: [],
  });
  if (task.status !== "needs_you") throw new Error("Expected a question");
  const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
    ([, message]) => {
      const { listings } = JSON.parse(message!.content) as {
        listings: { id: number }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          fits: listings.map(({ id }) => ({
            id,
            s: 72,
            why: "Your experience matches the SQL work",
            r: ["related", "SQL work"],
            p: ["aligned", "Remote"],
            c: ["strong", "SQL experience"],
          })),
        }),
      });
    },
  );
  const scriptedEngine = createListingSearchEngine({
    aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
    browserRuntime: {},
  });
  engine.fitJobs.mockImplementation((input) => scriptedEngine.fitJobs(input));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const priorAnswer = { question: "Do you need sponsorship?", answer: "No" };
    applications.needsYou.remember({
      key: "sponsorship",
      prompt: priorAnswer.question,
      answer: priorAnswer.answer,
      input: "text",
      options: [],
      scope: {},
    });
    context.savedAnswers = readSavedFitAnswers(store);
    // The legacy store has the same full fingerprint and can adopt the split
    // without making any of its scores stale.
    store.syncFitContext(fitContextFingerprint(context));
    store.setFit(
      [opened, high, ready, shortlisted, low].map((id) => ({
        id,
        score: id === high ? 82 : 25,
        summary: "Earlier score",
        reasons: [],
        gaps: [],
      })),
    );
    expect(await runner.scoreUnscored()).toBe(0);
    expect(store.getJob(high)?.fitStale).toBe(false);

    expect(
      applications.needsYou.answer({
        id: task.task.id,
        answer: "Two weeks",
        remember: true,
      }).resolved,
    ).toBe(true);
    context.savedAnswers = readSavedFitAnswers(store);
    await vi.advanceTimersByTimeAsync(300);
    expect(chatWithTools).not.toHaveBeenCalled();
    expect(store.unscoredJobIds(10)).toEqual([]);
    for (const id of [opened, high, low]) {
      expect(store.getJob(id)).toMatchObject({
        fitStale: true,
        fit: { summary: "Earlier score" },
      });
    }
    for (const id of [ready, shortlisted]) {
      expect(store.getJob(id)).toMatchObject({
        fitStale: false,
        fit: { summary: "Earlier score" },
      });
    }

    runner.prioritizeFit([opened]);
    runner.prioritizeFit([]);
    runner.prioritizeFit([opened]);
    await vi.advanceTimersByTimeAsync(300);
    expect(chatWithTools).toHaveBeenCalledOnce();
    const [, message] = chatWithTools.mock.calls[0]![0];
    const input = JSON.parse(message!.content) as {
      listings: { id: number }[];
      savedAnswers: SavedFitAnswer[];
    };
    expect(input.listings.map(({ id }) => id)).toEqual([opened]);
    expect(input.savedAnswers).toEqual(context.savedAnswers);
    for (const answer of input.savedAnswers)
      expect(answer.savedAt).toBeTypeOf("number");
    expect(input.savedAnswers).toMatchObject([
      priorAnswer,
      { question: "What is your notice period?", answer: "Two weeks" },
    ]);
    expect(store.getJob(opened)).toMatchObject({
      fitScore: 72,
      fitStale: false,
    });
    expect(store.getJob(high)).toMatchObject({ fitScore: 82, fitStale: true });

    runner.prioritizeFit([]);
    engine.fitJobs.mockClear();
    context.profile.headline = "SQL database engineer";
    await runner.scoreUnscored();
    // Profile edit keeps shortlisted/resume locked and unviewed found jobs view-deferred (fit_stale=4).
    expect(engine.fitJobs).not.toHaveBeenCalled();
    expect(store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(low)).toEqual(
      { fit_stale: 4 },
    );
    expect(store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(ready)).toEqual(
      { fit_stale: 0 },
    );
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(shortlisted),
    ).toEqual({ fit_stale: 0 });
    expect(store.unscoredJobIds(10)).toEqual([]);
    // Viewing low promotes ONLY low without sweeping opened or high.
    engine.fitJobs.mockClear();
    runner.prioritizeFit([low]);
    await vi.advanceTimersByTimeAsync(300);
    expect(
      engine.fitJobs.mock.calls.flatMap(([input]) =>
        input.jobs.map(({ id }) => id),
      ),
    ).toEqual([low]);
    expect(store.getJob(low)?.fitStale).toBe(false);
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(high),
    ).toEqual({ fit_stale: 4 });
    expect(store.unscoredJobIds(10)).toEqual([]);
  } finally {
    runner.suspend();
    vi.useRealTimers();
  }
});

test("validated cards record successful access, while later auth evidence wins", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://partial.example/source" });
  sites.record(1, {
    health: "failed",
    staleReason:
      "Replay verification did not reproduce the expected path. No job cards were found.",
    instructionStatus: "draft",
    draftInstructionId: "draft-1",
  });
  context.sources = sites.enabled().map(jobSiteTarget);
  engine.collectSource.mockImplementation(async ({ target, onCards }) => {
    await onCards?.([
      ...numberedCards(target.id, 5, "Backend Engineer"),
      ...numberedCards(target.id, 250, "Nurse", 5),
    ]);
    // Health stays non-healthy until collection and detail reads settle cleanly.
    expect(sites.get(1)).toMatchObject({
      health: "failed",
      instructionStatus: "draft",
      draftInstructionId: "draft-1",
    });
    return { cards: [], complete: true, pagesRead: 1, notes: [] };
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(sites.get(1)).toMatchObject({
    health: "healthy",
    lane: "http",
    staleReason: null,
    instructionStatus: "draft",
    validatedInstructionId: null,
  });
  expect(sites.get(1)?.lastSearchedAt).toBeTruthy();
  expect(createSearchSourcesStore(store).list({}).rows[0]).toMatchObject({
    state: "done",
    related: 5,
  });
  engine.collectSource.mockImplementation(() =>
    Promise.resolve({
      cards: [],
      complete: false,
      needsYou: true,
      blockedBy: "sign_in",
      pagesRead: 1,
      notes: [],
    }),
  );
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(sites.get(1)?.health).toBe("needs_sign_in");
});

test.each([false, true])(
  "successful collection does not close an access ticket before detail reads (blocked=%s)",
  async (blocked) => {
    const { runner, engine, store, context } = setup();
    const sites = createJobSitesStore(store);
    const access = createSourceAccessStore(store);
    sites.add({ text: "https://partial.example/source" });
    const failedReplay = "Replay recorded no posting samples.";
    sites.record(1, {
      health: "failed",
      staleReason: failedReplay,
      instructionStatus: "draft",
    });
    context.sources = sites.enabled().map(jobSiteTarget);
    access.request(1, "Sign in");
    const gate = deferred<void>();
    engine.collectSource.mockImplementation(async ({ target, onCards }) => {
      await onCards?.(numberedCards(target.id, 1, "Backend Engineer"));
      // Collection can pool these into one wave or several; all detail work
      // remains held while access is checked below.
      await onCards?.([
        ...numberedCards(target.id, 1, "Backend Engineer", 1),
        ...numberedCards(target.id, 99, "Nurse", 2),
        ...numberedCards(target.id, 1, "Backend Engineer", 101),
        ...numberedCards(target.id, 199, "Nurse", 102),
      ]);
      return { cards: [], complete: true, pagesRead: 1, notes: [] };
    });
    engine.readListings.mockImplementation(async ({ cards }) => {
      await gate.promise;
      return blocked
        ? {
            jobs: [],
            failures: cards.map(({ url }) => ({
              url,
              reason: "Verification required",
              needsYou: true,
              blockedBy: "sign_in",
            })),
          }
        : { jobs: cards.map(found), failures: [] };
    });
    await runner.retrySource(1);
    await vi.waitFor(() => expect(engine.readListings).toHaveBeenCalled());
    expect(access.pending(1)).toBe(true);
    expect(sites.get(1)).toMatchObject({
      health: "failed",
      staleReason: failedReplay,
    });
    gate.resolve(undefined);
    await finished(runner);
    expect(access.pending(1)).toBe(blocked);
    expect(sites.get(1)).toMatchObject({
      health: blocked ? "needs_sign_in" : "healthy",
      staleReason: blocked ? failedReplay : null,
      instructionStatus: "draft",
    });
  },
);

test("fit batches run in parallel up to the limit", async () => {
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 120, LONG_LISTING);
  let inFlight = 0,
    peak = 0;
  engine.fitJobs.mockImplementation(async ({ jobs }) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((done) => setTimeout(done, 5));
    inFlight--;
    return jobs.map(({ id }) => ({
      id,
      score: 80,
      summary: "Fit",
      reasons: [],
      gaps: [],
    }));
  });
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
  );
  queue.enqueue(ids);
  await queue.drain();
  expect(peak).toBe(4);
  expect(engine.fitJobs.mock.calls.length).toBeGreaterThan(4);
  expect(queue.scored).toBe(ids.length);
  expect(queue.needsAnotherPass).toBe(false);
  controller.abort();
});

test("fit queues share a prefix after the first completed response and rewarm after idle or edits", async () => {
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 360, LONG_LISTING);
  const controller = new AbortController();
  let time = 0;
  const requests = createFitRequests(controller.signal, () => time);
  const model = scriptedFit(engine);
  const createQueue = (note: string) =>
    createFitQueue(
      { store, engine, readContext: () => Promise.resolve(context) },
      context,
      controller.signal,
      6,
      () => {},
      () => {},
      JobSearchSettingsSchema.parse({ note, postedWithin: "any" }),
      undefined,
      requests,
    );
  const first = createQueue("Focus on backend roles");
  const second = createQueue("Explore database roles");
  const runWave = async (start: number, warmed: boolean) => {
    first.enqueue(ids.slice(start, start + 50));
    second.enqueue(ids.slice(start + 50, start + 90));
    const work = Promise.all([first.drain(), second.drain()]);
    await yieldTurn();
    if (!warmed) {
      expect(model.open).toHaveLength(1);
      model.answerAll();
    }
    await vi.waitFor(() => expect(model.open).toHaveLength(6));
    await model.settle(work);
  };

  try {
    await runWave(0, false);
    time += 3 * 60_000;
    await runWave(90, true);
    time += 4 * 60_000;
    await runWave(180, false);

    context.searchPreferences = {
      ...context.searchPreferences,
      targetRoles: ["Database Engineer"],
    };
    createProfileStore(store).patch({
      fields: { headline: "Database Engineer" },
    });
    await runWave(270, false);
    expect(store.unscoredJobIds(ids.length)).toEqual([]);
    expect(first.scored + second.scored).toBe(ids.length);
    expect(model.repeats()).toEqual([]);
  } finally {
    controller.abort();
  }
});

test("a new search note keeps the wire prefix warm and changes the score's input fingerprint", async () => {
  const traceDir = mkdtempSync(path.join(tmpdir(), "nestor-fit-batch-trace-"));
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = traceDir;
  const { context, engine, store } = setup();
  const [id] = seedBacklog(store, 1, "Complete listing: requires SQL.");
  const controller = new AbortController();
  let time = 100;
  const requests = createFitRequests(controller.signal, () => time);
  const errors = vi.fn();

  engine.fitJobs.mockImplementation(({ jobs, onUsage }) => {
    time += 300;
    onUsage?.({
      inputTokens: 100,
      cachedInputTokens: 60,
      outputTokens: 7,
      reasoningTokens: 5,
    });
    onUsage?.({
      inputTokens: 25,
      cachedInputTokens: 15,
      outputTokens: 3,
      reasoningTokens: 2,
    });
    return Promise.resolve(
      jobs.map(({ id }) => ({
        id,
        score: 80,
        summary: "Fit",
        reasons: [],
        gaps: [],
      })),
    );
  });

  try {
    const notes = ["Focus on backend work", "Consider data engineering"];
    const fingerprints = [];
    for (const note of notes) {
      const queue = createFitQueue(
        { store, engine, readContext: () => Promise.resolve(context) },
        context,
        controller.signal,
        6,
        () => {},
        errors,
        JobSearchSettingsSchema.parse({ note, postedWithin: "any" }),
        undefined,
        requests,
      );
      queue.enqueue([id!]);
      time += 75;
      await queue.drain();
      const job = store.getJob(id!)!;
      expect(job.fit?.inputFingerprint).toBe(
        fitInputFingerprint(fitContextFingerprint(context, note), job),
      );
      fingerprints.push(job.fit?.inputFingerprint);
      store.sql("UPDATE jobs SET fit_stale=1 WHERE id=?").run(id!);
    }
    expect(errors).not.toHaveBeenCalled();
    expect(engine.fitJobs.mock.calls.map(([input]) => input.request)).toEqual(
      notes,
    );
    expect(new Set(fingerprints).size).toBe(2);

    const events = readFileSync(
      path.join(traceDir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ event }) => event === "fit_batch_completed");
    expect(events).toHaveLength(2);
    for (const [index, event] of events.entries()) {
      const { at, pid, seq, ...batch } = event;
      expect(at).toEqual(expect.any(String));
      expect(pid).toBe(process.pid);
      expect(seq).toEqual(expect.any(Number));
      expect(batch).toEqual({
        event: "fit_batch_completed",
        batchSize: 1,
        lane: "priority",
        queueWaitMs: 75,
        concurrencyLimit: index === 0 ? 1 : 6,
        prefixWarm: index > 0,
        inputTokens: 125,
        cachedInputTokens: 75,
        cachedInputSharePct: 60,
        reasoningTokens: 7,
        durationMs: 300,
      });
    }
  } finally {
    controller.abort();
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    rmSync(traceDir, { recursive: true, force: true });
  }
});

test("discovery flushes the first fresh lead batch promptly, coalesces subsequent priority trickles, and flushes visible jobs or a drain immediately", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 8, "Complete listing: requires SQL.");
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    2,
    () => {},
    () => {},
  );
  const batches = () =>
    engine.fitJobs.mock.calls.map(([input]) => input.jobs.map(({ id }) => id));
  try {
    // First single fresh job coalesces briefly (250ms) instead of waiting 25s.
    queue.enqueue([ids[0]!]);
    await vi.advanceTimersByTimeAsync(100);
    expect(batches()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(batches()).toEqual([[ids[0]!]]);

    // Subsequent trickling priority jobs coalesce up to the shorter priority wait (3s).
    for (const id of ids.slice(1, 4)) {
      queue.enqueue([id]);
      await vi.advanceTimersByTimeAsync(900);
      expect(batches()).toHaveLength(1);
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(batches()[1]).toEqual(ids.slice(1, 4));

    queue.enqueue(ids.slice(4, 6));
    const visible = ids[5]!;
    queue.prioritize([visible]);
    await vi.advanceTimersByTimeAsync(0);
    expect(batches()[2]).toEqual([visible, ids[4]]);

    queue.enqueue(ids.slice(6));
    await queue.drain();
    expect(batches()[3]).toEqual(ids.slice(6));
    expect(queue.scored).toBe(ids.length);
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});

test("a failed fit warming batch releases the next batch to warm the prefix", async () => {
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 90, LONG_LISTING);
  const controller = new AbortController();
  const model = scriptedFit(engine);
  const errors = vi.fn();
  const failed = deferred<JobFitUpdate[]>();
  const error = new Error("Fit request failed");
  engine.fitJobs.mockImplementationOnce(async () => {
    await failed.promise;
    throw error;
  });
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    6,
    () => {},
    errors,
  );
  try {
    queue.enqueue(ids);
    const work = queue.drain();
    await yieldTurn();
    expect(engine.fitJobs).toHaveBeenCalledOnce();
    failed.resolve([]);
    await yieldTurn();
    expect(model.open).toHaveLength(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith(error);
    model.answerAll();
    await vi.waitFor(() => expect(model.open).toHaveLength(6));
    await model.settle(work);
    expect(store.unscoredJobIds(ids.length)).toEqual(
      engine.fitJobs.mock.calls[0]![0].jobs.map(({ id }) => id),
    );
  } finally {
    controller.abort();
  }
});

test("unanswered fit work reports the omitted ids and remains saved for continuation", async () => {
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 120, LONG_LISTING);
  engine.fitJobs.mockResolvedValue([]);
  const errors: unknown[] = [];
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    (error) => errors.push(error),
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
  );
  queue.enqueue(ids);
  await queue.drain();
  expect(queue.scored).toBe(0);
  expect(store.unscoredJobIds(200)).toEqual(ids);
  expect(errors.length).toBeGreaterThan(0);
  expect(
    errors.every(
      (error) =>
        error instanceof Error && error.message.includes("omitted job ids"),
    ),
  ).toBe(true);
  expect(
    engine.fitJobs.mock.calls.flatMap(([input]) =>
      input.jobs.map((job) => job.id),
    ),
  ).toEqual(ids);
  controller.abort();
});

test.each(["HTTP 500", "partial JSON repair"] as const)(
  "%s keeps unfinished Fit IDs stale and automatically retries only those IDs",
  async (failure) => {
    const { runner, engine, store } = setup();
    const ids = seedBacklog(store, 12, "Build and operate production APIs.");
    store.setFit(
      ids.map((id) => ({
        id,
        score: 40,
        summary: "Previous fit",
        reasons: [],
        gaps: [],
      })),
    );
    store.sql("UPDATE jobs SET fit_stale=1").run();
    const complete = failure === "HTTP 500" ? [] : ids.slice(0, 6);
    const outstanding = ids.filter((id) => !complete.includes(id));
    let recovered = false;
    const chatWithTools = vi.fn<
      NonNullable<JobFinderAiClient["chatWithTools"]>
    >((messages) => {
      const { listings, repair } = JSON.parse(messages[1]!.content) as {
        listings: { id: number }[];
        repair?: unknown;
      };
      if (!recovered) {
        if (failure === "HTTP 500")
          return Promise.reject(
            new ModelRequestHttpError("Upstream failure", 500, null),
          );
        if (!repair) return Promise.resolve({ content: '{"fits":[' });
      }
      return Promise.resolve({
        content: JSON.stringify({
          fits: listings
            .filter(({ id }) => recovered || complete.includes(id))
            .map(({ id }) => ({
              id,
              s: 82,
              why: "Relevant experience",
              r: ["related", "API work"],
              p: ["aligned", "Remote"],
              c: ["strong", "Production experience"],
            })),
        }),
      });
    });
    const listingEngine = createListingSearchEngine({
      aiClient: { ...createDeterministicJobFinderAiClient(), chatWithTools },
      browserRuntime: {},
    });
    engine.fitJobs.mockImplementation((input) => listingEngine.fitJobs(input));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await runner.scoreUnscored()).toBe(complete.length);
      expect(store.unscoredJobIds(12).toSorted()).toEqual(
        outstanding.toSorted(),
      );
      for (const id of outstanding)
        expect(store.getJob(id)?.fitStale).toBe(true);
      for (const id of complete)
        expect(store.getJob(id)).toMatchObject({
          fitStale: false,
          fitScore: 82,
        });
      recovered = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(
        engine.fitJobs.mock.calls.map(([{ jobs }]) =>
          jobs.map(({ id }) => id).toSorted(),
        ),
      ).toEqual([ids.toSorted(), outstanding.toSorted()]);
      expect(store.unscoredJobIds(12)).toEqual([]);
      expect(runner.status()).toMatchObject({
        fitRunning: false,
        fitChecking: 0,
        fitError: null,
      });
    } finally {
      runner.suspend();
      vi.useRealTimers();
    }
  },
);

test("a search the person starts may use a browser they closed; background fit may not", async () => {
  const { store, engine, context } = setup();
  const onExplicitStart = vi.fn();
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    onExplicitStart,
  });
  runners.push(runner);
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(onExplicitStart).toHaveBeenCalledTimes(1);
  await runner.scoreUnscored();
  expect(onExplicitStart).toHaveBeenCalledTimes(1);
  await expect(runner.keepReading()).rejects.toThrow();
  expect(onExplicitStart).toHaveBeenCalledTimes(2);
});

test("failed fit work retains jobs and retries saved listings without reading sites", async () => {
  const { runner, engine, store } = setup();
  const original = engine.fitJobs.getMockImplementation()!;
  engine.fitJobs.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return [];
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(engine.fitJobs).toHaveBeenCalledOnce();
  expect(runner.status().fitError).toContain("omitted job ids");
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);
  const reads = engine.readListings.mock.calls.length;
  const screens = engine.screenCards.mock.calls.length;
  const collect = engine.collectSource.mock.calls.length;
  const gate = deferred<JobFitUpdate[]>();
  engine.fitJobs.mockImplementationOnce(() => gate.promise);
  const readFitCalls = engine.fitJobs.mock.calls.length;
  const retry = runner.scoreUnscored();
  expect(runner.status().fitRunning).toBe(true);
  await vi.waitFor(() =>
    expect(engine.fitJobs).toHaveBeenCalledTimes(readFitCalls + 1),
  );
  runner.stop();
  await retry;
  expect(runner.status().fitRunning).toBe(false);
  expect(store.unscoredJobIds(100)).toHaveLength(1);
  gate.resolve([]);
  engine.fitJobs.mockImplementation(original);
  expect(await runner.scoreUnscored()).toBe(1);
  expect(runner.status()).toMatchObject({
    fitRunning: false,
    fitChecking: 0,
    fitError: null,
  });
  expect(engine.readListings).toHaveBeenCalledTimes(reads);
  expect(engine.screenCards).toHaveBeenCalledTimes(screens);
  expect(engine.collectSource).toHaveBeenCalledTimes(collect);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(readFitCalls + 2);
});

test("complete fit batches persist before later work is cancelled", async () => {
  const { runner, engine, store } = setup();
  const gate = deferred<JobFitUpdate[]>();
  engine.fitJobs.mockImplementation(async ({ jobs, onBatch }) => {
    await onBatch?.(
      jobs.map((job) => ({
        id: job.id,
        score: 77,
        summary: "Complete model judgment",
        reasons: [],
        gaps: [],
      })),
    );
    return gate.promise;
  });
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() =>
    expect(store.listJobs({ stage: "found" }).rows[0]?.fitScore).toBe(77),
  );
  expect(runner.status().fitRunning).toBe(true);
  runner.stop();
  await finished(runner);
  gate.resolve([]);
  expect(store.listJobs({ stage: "found" }).rows[0]?.fitScore).toBe(77);
  expect(runner.status()).toMatchObject({ fitRunning: false, fitChecking: 0 });
});

/**
 * A scripted model that holds every fit request until the test answers it,
 * and records each listing it is asked about under its input fingerprint.
 */
function scriptedFit(engine: ReturnType<typeof setup>["engine"]) {
  const asked: string[] = [];
  const open: { ids: number[]; answer: () => void; signal?: AbortSignal }[] =
    [];
  engine.fitJobs.mockImplementation(
    ({ jobs, signal }) =>
      new Promise((resolve, reject) => {
        for (const job of jobs)
          asked.push(`${job.id}:${fitInputFingerprint("facts", job)}`);
        const request = {
          ids: jobs.map((job) => job.id),
          ...(signal ? { signal } : {}),
          answer: () =>
            resolve(
              jobs.map((job) => ({
                id: job.id,
                score: 70,
                summary: "Scripted judgment",
                reasons: [],
                gaps: [],
              })),
            ),
        };
        open.push(request);
        signal?.addEventListener(
          "abort",
          () => reject(new Error("The fit request was cancelled.")),
          { once: true },
        );
      }),
  );
  return {
    asked,
    open,
    /** Answers every request sent so far. */
    answerAll() {
      for (const request of open.splice(0)) request.answer();
    },
    /** Keeps answering what is asked until `work` settles. */
    async settle<T>(work: Promise<T>): Promise<T> {
      let done = false;
      void work.then(
        () => (done = true),
        () => (done = true),
      );
      while (!done) {
        for (const request of open.splice(0)) request.answer();
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      return work;
    },
    /** Each listing asked about more than once for the same inputs. */
    repeats() {
      const counts = new Map<string, number>();
      for (const key of asked) counts.set(key, (counts.get(key) ?? 0) + 1);
      return [...counts].filter(([, n]) => n > 1).map(([key]) => key);
    },
  };
}

test.each(["background", "search"] as const)(
  "an edit replaces queued work during %s scoring and fences responses already sent",
  async (mode) => {
    const { runner, engine, context, store } = setup();
    context.sources = [];
    const ids = seedBacklog(store, 120, LONG_LISTING);
    const score = engine.fitJobs.getMockImplementation()!;
    const model = scriptedFit(engine);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      if (mode === "search") await runner.start({ postedWithin: "any" });
      const pass =
        mode === "search" ? finished(runner) : runner.scoreUnscored();
      await vi.advanceTimersByTimeAsync(0);
      expect(model.open).toHaveLength(1);
      model.answerAll();
      await vi.advanceTimersByTimeAsync(0);
      expect(model.open).toHaveLength(6);
      const [late, ...earlier] = model.open.splice(0);
      expect(late).toBeDefined();
      const previousCalls = engine.fitJobs.mock.calls.length;
      const sent = engine.fitJobs.mock.calls.flatMap(([input]) =>
        input.jobs.map(({ id }) => id),
      );
      const visible = ids.findLast((id) => !sent.includes(id))!;
      const profile = createProfileStore(store);
      context.profile = { ...context.profile, headline: "Database engineer" };
      profile.patch({ fields: { headline: context.profile.headline } });
      for (const request of earlier) request.answer();
      await vi.advanceTimersByTimeAsync(5000);
      expect(engine.fitJobs).toHaveBeenCalledTimes(previousCalls);
      context.profile = { ...context.profile, headline: "Platform engineer" };
      profile.patch({ fields: { headline: context.profile.headline } });
      runner.prioritizeFit([visible]);

      engine.fitJobs.mockImplementation(score);
      await vi.advanceTimersByTimeAsync(9999);
      expect(engine.fitJobs).toHaveBeenCalledTimes(previousCalls);
      await vi.advanceTimersByTimeAsync(1);
      const latest = () => engine.fitJobs.mock.calls.slice(previousCalls);
      expect(latest()[0]?.[0].jobs[0]?.id).toBe(visible);
      expect(late!.signal?.aborted).toBe(false);
      late!.answer();
      await pass;
      expect(
        latest().every(
          ([input]) => input.context.profile.headline === "Platform engineer",
        ),
      ).toBe(true);
      const alreadyScoredBeforeEdit = engine.fitJobs.mock.calls[0]![0].jobs.map(
        ({ id }) => id,
      );
      const expectedLatest = ids.filter(
        (id) => !alreadyScoredBeforeEdit.includes(id),
      );
      expect(
        latest()
          .flatMap(([input]) => input.jobs.map(({ id }) => id))
          .toSorted((a, b) => a - b),
      ).toEqual(expectedLatest);
      expect(store.unscoredJobIds(200)).toEqual([]);
      expect(store.getJob(late!.ids[0]!)?.fitScore).toBe(82);
      // Already-scored non-visible found jobs stay view-deferred (fit_stale=4).
      for (const id of alreadyScoredBeforeEdit) {
        expect(
          store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id),
        ).toEqual({ fit_stale: 4 });
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

test("a paid fit answer is reused when profile edits return to its exact inputs", async () => {
  const { runner, engine, context, store } = setup();
  await runner.scoreUnscored();
  const [id] = seedBacklog(store, 1, "Complete listing: requires SQL.");
  const originalHeadline = context.profile.headline;
  const profile = createProfileStore(store);
  const model = scriptedFit(engine);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const pass = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(0);
    context.profile = { ...context.profile, headline: "Database engineer" };
    profile.patch({ fields: { headline: context.profile.headline } });
    model.answerAll();
    await vi.advanceTimersByTimeAsync(4000);
    expect(store.getJob(id!)?.fitScore).toBeNull();
    context.profile = { ...context.profile, headline: originalHeadline };
    profile.patch({ fields: { headline: originalHeadline } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pass).toBe(1);
    expect(engine.fitJobs).toHaveBeenCalledOnce();
    expect(store.getJob(id!)).toMatchObject({ fitScore: 70, fitStale: false });
  } finally {
    vi.useRealTimers();
  }
});

test("Stop keeps fit requests already sent; a new search mid-batch and new cards never ask about the same inputs twice", async () => {
  const { runner, engine, store } = setup();
  const backlog = seedBacklog(store, 120, LONG_LISTING);
  const model = scriptedFit(engine);
  await runner.start({ postedWithin: "any" });
  await vi.waitFor(() => expect(model.open).toHaveLength(1));
  model.answerAll();
  await vi.waitFor(() => expect(model.open.length).toBe(6));
  const sentBeforeStop = model.open.flatMap((request) => request.ids);
  runner.stop();
  expect(runner.status().search?.state).toBe("stopped");
  // The person searches again at once, while the first requests are unanswered.
  await runner.start({ postedWithin: "any" });
  // New cards arrive mid-batch: one repeats a listing in flight unchanged, one
  // brings a longer description for another listing in flight.
  const unchanged = store.getJob(sentBeforeStop[0]!)!;
  const changed = store.getJob(sentBeforeStop[1]!)!;
  const listing = (job: typeof unchanged, description: string) => ({
    ...found(card("seed")),
    title: job.title,
    sourceJobId: job.title.split(" ").at(-1)!,
    url: job.url,
    description,
  });
  store.saveFoundJobs({
    searchId: "cards",
    jobs: [
      listing(unchanged, unchanged.description),
      listing(changed, `${changed.description} Also: Kubernetes.`),
    ],
  });
  expect(store.getJob(changed.id)?.description).toContain("Kubernetes");
  // Requests the stopped search sent still count toward the person's limit.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(model.open).toHaveLength(6);
  await model.settle(finished(runner));
  await model.settle(runner.scoreUnscored());
  expect(store.unscoredJobIds(200)).toEqual([]);
  expect(model.repeats()).toEqual([]);
  // Every answer the model gave before and after Stop was stored.
  for (const id of [...backlog, ...sentBeforeStop])
    expect(store.getJob(id)?.fitScore).toBe(70);
  const askedAbout = (id: number) =>
    model.asked.filter((key) => key.startsWith(`${id}:`)).length;
  expect(askedAbout(unchanged.id)).toBe(1);
  // Its facts changed while it was in flight: one request per version.
  expect(askedAbout(changed.id)).toBe(2);
  expect(askedAbout(backlog.at(-1)!)).toBe(1);
});

test("background fit sent at startup keeps its answers when a search starts, and the search waits for them", async () => {
  const { runner, engine, store } = setup();
  const backlog = seedBacklog(store, 120, LONG_LISTING);
  const model = scriptedFit(engine);
  const background = runner.scoreUnscored();
  await vi.waitFor(() => expect(model.open).toHaveLength(1));
  model.answerAll();
  await vi.waitFor(() => expect(model.open.length).toBe(6));
  const sentAtStartup = model.open.flatMap((request) => request.ids);
  await runner.start({ postedWithin: "any" });
  expect(await background).toBe(engine.fitJobs.mock.calls[0]![0].jobs.length);
  expect(model.open.every((request) => !request.signal?.aborted)).toBe(true);
  await model.settle(finished(runner));
  for (const id of sentAtStartup) expect(store.getJob(id)?.fitScore).toBe(70);
  expect(store.unscoredJobIds(200)).toEqual([]);
  expect(model.repeats()).toEqual([]);
  // Each saved listing, from the backlog and the search, was asked about once.
  expect(model.asked).toHaveLength(store.stageCounts().found);
  expect(store.stageCounts().found).toBeGreaterThan(backlog.length);
});

test("quitting cancels a fit request already sent", async () => {
  const { runner, engine, store } = setup();
  seedBacklog(store, 3, LONG_LISTING);
  const model = scriptedFit(engine);
  void runner.scoreUnscored();
  await vi.waitFor(() => expect(model.open.length).toBe(1));
  runner.suspend();
  expect(model.open[0]!.signal?.aborted).toBe(true);
});

test("a stale flag on unchanged inputs keeps the stored answer without asking again", async () => {
  const { runner, engine, store, context } = setup();
  context.sources = [];
  const [id] = seedBacklog(store, 1, LONG_LISTING);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  const job = store.getJob(id!)!;
  // A pay figure the listing's text already carried: the fit inputs are the same.
  store.saveFoundJobs({
    searchId: "again",
    jobs: [
      {
        ...found(card("seed")),
        title: job.title,
        sourceJobId: "0",
        url: job.url,
        description: job.description,
        salaryMin: 150_000,
        facts: job.facts,
      },
    ],
  });
  expect(store.getJob(id!)?.fitStale).toBe(true);
  await runner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  expect(store.getJob(id!)).toMatchObject({ fitScore: 82, fitStale: false });
});

test("healthy-source jobs persist and score while another source detail is held", async () => {
  const { runner, engine, store } = setup();
  const held = deferred<Awaited<ReturnType<JobSearchEngine["readListings"]>>>();
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: [card(target.id)],
      pagesRead: 1,
      complete: true,
      notes: [],
    }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    cards[0]?.sourceId === "one"
      ? held.promise
      : Promise.resolve({
          jobs: cards.map((row) => ({
            ...found(row),
            company: `Employer ${row.sourceId}`,
          })),
          failures: [],
        }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await runner.start({ depth: "thorough", postedWithin: "any" });
    await vi.waitFor(() => {
      const rows = store.listJobs({ stage: "found" }).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.fitScore).toBeNull();
    });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(store.listJobs({ stage: "found" }).rows[0]?.fitScore).toBe(82);
    expect(runner.status().search?.state).toBe("running");
    expect(
      engine.readListings.mock.calls.some(
        ([input]) => input.cards[0]?.sourceId === "one",
      ),
    ).toBe(true);
    held.resolve({ jobs: [found(card("one"))], failures: [] });
    await finished(runner);
    expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("a saved access ticket does not skip the next real search attempt", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://retry.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  createSourceAccessStore(store).request(1, "Sign-in failed on an earlier run");
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(engine.collectSource).toHaveBeenCalled();
  expect(createSourceAccessStore(store).pending(1)).toBe(false);
  expect(createSearchSourcesStore(store).list({}).rows[0]?.state).toBe("done");
});

test("late collection progress preserves the actual listing failure in the final source report", async () => {
  const { runner, engine, store, context } = setup();
  context.sources = context.sources.slice(0, 1);
  engine.screenCards.mockImplementation(({ cards }) =>
    Promise.resolve({
      related: [],
      seen: [],
      skipped: 0,
      failed: cards.map((card) => ({
        url: card.url,
        reason: "The listing connection was reset",
      })),
    }),
  );
  engine.collectSource.mockImplementation(async (input) => {
    await input.onCards?.(numberedCards(input.target.id, 100));
    input.message("Asking the assistant what to do next");
    return {
      cards: [],
      complete: true,
      pagesRead: 1,
      notes: ["Inventory read"],
    };
  });
  await runner.start({ depth: "quick", postedWithin: "any" });
  await finished(runner);
  const row = createSearchSourcesStore(store).list({}).rows[0];
  expect(row?.state).toBe("partial");
  expect(row?.message).toContain("listing connection was reset");
  expect(row?.message).not.toContain("Asking the assistant");
});

test.each(["HTTP 410", "connection reset", "HTTP 503"])(
  "a listing's %s reaches the browser decider without failing its source or losing its sibling",
  async (reason) => {
    const { runner, engine, store, context } = setup();
    context.sources = context.sources.slice(0, 1);
    engine.collectSource.mockImplementation(({ target }) =>
      Promise.resolve({
        cards: [
          card(target.id, "Backend Engineer"),
          card(target.id, "Platform Engineer"),
        ].map((row, index) => ({ ...row, url: `${row.url}/${index}` })),
        pagesRead: 1,
        complete: true,
        notes: ["All observed pages covered."],
      }),
    );
    engine.readListings.mockImplementation(({ cards, lane }) =>
      Promise.resolve(
        lane === "browser"
          ? {
              jobs: [],
              failures: cards.map((row) => ({
                url: row.url,
                reason: `The browser model read this listing: ${reason}`,
              })),
            }
          : {
              jobs: [found(cards[0]!)],
              failures: [{ url: cards[1]!.url, reason, requiresBrowser: true }],
            },
      ),
    );
    await runner.start({ depth: "thorough", postedWithin: "any" });
    await finished(runner);
    expect(
      engine.readListings.mock.calls.some(
        ([input]) =>
          input.lane === "browser" && input.cards[0]?.url.endsWith("/1"),
      ),
    ).toBe(true);
    expect(store.stageCounts().found).toBe(1);
    const row = createSearchSourcesStore(store).list({}).rows[0];
    expect(row?.state).toBe("partial");
    expect(row?.failedReads).toBe(1);
    expect(row?.message).toContain(reason);
    expect(runner.status().search?.state).toBe("done");
  },
);

test("a thrown HTTP read reaches the browser decider and keeps every recovered listing", async () => {
  const { runner, engine, store } = setup();
  engine.readListings.mockImplementation(({ lane, cards }) => {
    if (lane === "http") throw new Error("HTTP connection failed");
    return Promise.resolve({ jobs: cards.map(found), failures: [] });
  });
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  expect(store.stageCounts().found).toBe(1);
  expect(
    createSearchSourcesStore(store)
      .list({})
      .rows.every((row) => row.state === "done"),
  ).toBe(true);
});

test("queued browser collection starts when the only browser lane frees", async () => {
  const { engine, store, context } = setup();
  const held = deferred<void>();
  const started: string[] = [];
  engine.collectSource.mockImplementation(async ({ target, lane }) => {
    if (lane === "http")
      return {
        cards: [],
        complete: false,
        requiresBrowser: true,
        pagesRead: 1,
        notes: ["HTTP did not finish"],
      };
    started.push(target.id);
    if (started.length === 1) await held.promise;
    return {
      cards: [card(target.id)],
      complete: true,
      pagesRead: 1,
      notes: ["Browser inventory complete"],
    };
  });
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    concurrency: { browser: 1 },
  });
  runners.push(runner);
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await vi.waitFor(() => expect(started).toHaveLength(1));
  expect(runner.status().progress?.browserQueued).toBe(1);
  held.resolve();
  await finished(runner);
  expect(started).toHaveLength(2);
  expect(store.stageCounts().found).toBe(1);
  expect(
    createSearchSourcesStore(store)
      .list({})
      .rows.every((row) => !row.message?.includes("HTTP did not finish")),
  ).toBe(true);
});

test.each([
  ["the starting URL", "https://one.example/", "https://one.example/"],
  ["a start URL fragment", "https://one.example/", "https://ONE.example/#jobs"],
  [
    "an index read this run",
    "https://one.example/jobs/page/2",
    "https://ONE.example/jobs/page/2/#jobs",
  ],
  [
    "an index in the page log",
    "https://one.example/roles/?page=2#top",
    "https://one.example/roles?page=2#jobs",
  ],
] as const)(
  "a listing read that lands on %s does not collect it again",
  async (kind, collected, landed) => {
    const { runner, engine, context, store } = setup();
    context.sources = context.sources.slice(0, 1);
    const listing = card("one");
    engine.collectSource.mockImplementation(({ indexPages, pageLog }) => {
      if (kind === "an index read this run") indexPages?.add(collected);
      if (kind === "an index in the page log")
        pageLog?.record(collected, collected, []);
      return Promise.resolve({
        cards: [listing],
        pagesRead: 1,
        complete: true,
        notes: [],
      });
    });
    engine.readListings.mockResolvedValue({
      jobs: [],
      failures: [],
      indexes: [{ requestedUrl: listing.url, indexUrl: landed }],
    });

    await runner.start({ depth: "thorough", postedWithin: "any" });
    await finished(runner);

    expect(engine.collectSource).toHaveBeenCalledOnce();
    expect(createSearchSourcesStore(store).list({}).rows).toEqual([
      expect.objectContaining({ state: "done", cards: 1, failedReads: 0 }),
    ]);
  },
);

test("indexUrlKey structurally strips redirect-added query params while keeping requested pagination and filter params distinct", () => {
  // Redirect from a posting URL to the board index with any redirect-added param collapses cleanly.
  expect(
    indexUrlKey(
      "https://board.example/jobs?from=missing-job#job=expired-slug",
      "https://board.example/companies/acme/jobs/123",
    ),
  ).toBe("https://board.example/jobs");
  expect(
    indexUrlKey(
      "https://board.example/jobs/?custom_notice=410",
      "https://board.example/jobs/expired-role",
    ),
  ).toBe("https://board.example/jobs");
  // Params preserved from requestedUrl stay intact while redirect-added params and utm_* are dropped.
  expect(
    indexUrlKey(
      "https://board.example/jobs?page=2&from=missing-job&utm_source=email",
      "https://board.example/jobs?page=2",
    ),
  ).toBe("https://board.example/jobs?page=2");
  // A param whose value changed during a redirect is also dropped.
  expect(
    indexUrlKey(
      "https://board.example/jobs?from=missing-job",
      "https://board.example/jobs?from=20",
    ),
  ).toBe("https://board.example/jobs");
  // Real pagination/date/filter params stay distinct when not added by a redirect.
  expect(indexUrlKey("https://board.example/jobs?page=2")).toBe(
    "https://board.example/jobs?page=2",
  );
  expect(
    indexUrlKey(
      "https://board.example/jobs?from=20",
      "https://board.example/jobs?from=20",
    ),
  ).toBe("https://board.example/jobs?from=20");
  expect(indexUrlKey("https://board.example/jobs?from=2026-11-01")).toBe(
    "https://board.example/jobs?from=2026-11-01",
  );
  expect(
    indexUrlKey(
      "https://board.example/jobs?department=engineering&remote=true&utm_medium=nav",
    ),
  ).toBe("https://board.example/jobs?department=engineering&remote=true");
});

test("an expired posting redirecting back to the board index with ?from=missing-job closes without re-collecting the board", async () => {
  const { runner, engine, store, context } = setup();
  const baseIndex = "https://one.example/jobs";
  context.sources = [{ ...context.sources[0]!, startingUrl: baseIndex }];
  const expiredCard: ListingCard = {
    url: "https://one.example/jobs/expired-role",
    title: "Staff Engineer",
    text: "Staff Engineer at Real Employer",
    cardFingerprint: "one:expired-role",
    sourceId: "one",
    sourceLabel: "one",
  };
  engine.collectSource.mockResolvedValue({
    cards: [expiredCard],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  engine.readListings.mockResolvedValue({
    jobs: [],
    failures: [],
    indexes: [
      {
        requestedUrl: expiredCard.url,
        indexUrl: `${baseIndex}?from=missing-job#job=expired-role`,
      },
    ],
  });

  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);

  expect(engine.collectSource).toHaveBeenCalledOnce();
  expect(createSearchSourcesStore(store).list({}).rows).toEqual([
    expect.objectContaining({ state: "done", cards: 1, failedReads: 0 }),
  ]);
});

test.each([true, false])(
  "an unfinished nested directory carries its own browser work into the next ordinary search (listed again: %s)",
  async (listedAgain) => {
    const { runner, engine, store, context } = setup();
    const target = context.sources[0]!;
    context.sources = [target];
    const index = target.startingUrl + "departments";
    const directory = {
      ...card(target.id),
      url: listedAgain ? index : target.startingUrl + "redirect",
      title: "Engineering roles",
      postedAt: "2020-01-01T00:00:00Z",
    };
    const role = { ...card(target.id), url: index + "/infra" };
    const fresh = {
      ...card(target.id, "Data Engineer"),
      url: target.startingUrl + "data",
    };
    const calls: string[] = [];
    const captured: unknown[] = [];
    let resumed = false;
    engine.collectSource.mockImplementation((input) => {
      if (input.target.startingUrl === target.startingUrl) {
        return Promise.resolve({
          cards: resumed
            ? listedAgain
              ? [directory, fresh]
              : [fresh]
            : [directory],
          complete: true,
          pagesRead: 1,
          notes: [],
        });
      }
      calls.push(input.lane);
      if (input.lane === "http")
        return Promise.resolve({
          cards: [],
          complete: false,
          requiresBrowser: true,
          pagesRead: 0,
          notes: [],
        });
      if (resumed) {
        captured.push(input.navigation?.read(index));
        return Promise.resolve({
          cards: [role],
          complete: true,
          pagesRead: 1,
          notes: [],
        });
      }
      input.navigation?.save(index, {
        currentUrl: index,
        visitedUrls: [index],
        savedAt: now,
        collected: 0,
        stepCount: 2,
        deferredWork: [
          { control: "Infrastructure", nextStep: "Open the team." },
        ],
      });
      return Promise.resolve({
        cards: [],
        complete: false,
        pagesRead: 1,
        notes: ["Team still unread."],
      });
    });
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards
          .filter((item) => item.url !== directory.url)
          .map((item) => ({
            ...found(item),
            sourceJobId: item.url,
          })),
        failures: [],
        indexes: cards
          .filter((item) => item.url === directory.url)
          .map(() => ({ requestedUrl: directory.url, indexUrl: index })),
      }),
    );
    const first = await runner.start({ depth: "quick", postedWithin: "any" });
    await finished(runner);
    const rows = createSearchSourcesStore(store);
    expect(rows.get(first.id, target.id)?.state).toBe("partial");
    resumed = true;
    const second = await runner.start({ depth: "quick", postedWithin: "week" });
    await finished(runner);
    expect(calls).toEqual(["http", "browser", "browser"]);
    expect(captured).toMatchObject([
      { deferredWork: [{ control: "Infrastructure" }] },
    ]);
    expect(rows.get(second.id, target.id)).toMatchObject({
      state: "done",
      added: 2,
    });
    expect(rows.navigation(first.id, target.id, index)).toBeNull();
    expect(rows.navigation(second.id, target.id, index)).toBeNull();
  },
);

test("an index the listing reader finds is collected once across fragments, in the browser when HTTP cannot", async () => {
  const { runner, engine, store, context } = setup();
  context.sources = [context.sources[0]!];
  const index = "https://one.example/categories/backend";
  const alias = "https://one.example/jobs/archived";
  const posting = (slug: string): ListingCard => ({
    url: `https://one.example/jobs/${slug}`,
    title: `Backend Engineer ${slug}`,
    text: `Backend Engineer ${slug} at Real Employer`,
    cardFingerprint: `one:${slug}`,
    sourceId: "one",
    sourceLabel: "one",
  });
  engine.collectSource.mockImplementation(({ target, lane, navigation }) => {
    if (target.startingUrl.startsWith(index)) {
      expect(navigation?.read(target.startingUrl)).toBeNull();
      return Promise.resolve(
        lane === "http"
          ? {
              cards: [],
              complete: false,
              requiresBrowser: true,
              pagesRead: 1,
              notes: ["The index needs the browser."],
            }
          : {
              cards: [posting("a"), posting("b")],
              complete: true,
              pagesRead: 1,
              notes: ["Saved from the page's data."],
            },
      );
    }
    navigation?.save(target.startingUrl, {
      currentUrl: `${target.startingUrl}?page=2`,
      visitedUrls: [target.startingUrl, index],
      collected: 0,
      stepCount: 1,
      savedAt: now,
    });
    return Promise.resolve({
      cards: [
        { ...posting("index"), url: index, title: "Backend Jobs" },
        { ...posting("archived"), url: alias },
      ],
      pagesRead: 1,
      complete: true,
      notes: [],
    });
  });
  engine.readListings.mockImplementation(({ cards, lane }) =>
    Promise.resolve({
      jobs: cards
        .filter((card) => card.url !== index && card.url !== alias)
        .map((card) => ({ ...found(card), sourceJobId: card.url })),
      failures:
        lane === "http" && cards.some((card) => card.url === alias)
          ? [
              {
                url: alias,
                reason: "JavaScript redirect",
                requiresBrowser: true,
              },
            ]
          : [],
      indexes: cards
        .filter(
          (card) =>
            card.url === index || (card.url === alias && lane === "browser"),
        )
        .map((card) => ({
          requestedUrl: card.url,
          indexUrl: `${index}#${card.url === alias ? "redirect" : "roles"}`,
        })),
    }),
  );
  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);
  expect(engine.collectSource.mock.calls.map(([input]) => input.lane)).toEqual([
    "http",
    "http",
    "browser",
  ]);
  expect(
    engine.readListings.mock.calls.flatMap(([input]) =>
      input.cards.map((card) => card.url),
    ),
  ).toEqual(
    expect.arrayContaining([
      index,
      "https://one.example/jobs/a",
      "https://one.example/jobs/b",
    ]),
  );
  expect(
    store
      .listJobs({ stage: "found" })
      .rows.map((row) => row.title)
      .sort(),
  ).toEqual(["Backend Engineer a", "Backend Engineer b"]);
  const [row] = createSearchSourcesStore(store).list({}).rows;
  expect(row).toMatchObject({ state: "done", failedReads: 0, cards: 4 });
  // The site's own collection and every index read share one record of the
  // index pages this search has read; only index reads skip them.
  const [main, ...indexReads] = engine.collectSource.mock.calls.map(
    ([input]) => input,
  );
  expect(main?.indexPages).toBeInstanceOf(Set);
  expect(main?.skipReadIndexPages).toBeUndefined();
  for (const input of indexReads) {
    expect(input.indexPages).toBe(main?.indexPages);
    expect(input.skipReadIndexPages).toBe(true);
  }
});

test("a full listing read does not flip a healthy source to needs_you or open a sign_in card", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  const access = createSourceAccessStore(store);
  sites.add({ text: "https://one.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const listing = card("1");
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards: target.id === "1" ? [listing] : [],
      pagesRead: 1,
      complete: true,
      notes: [],
    }),
  );
  engine.readListings.mockResolvedValue({
    jobs: [
      {
        ...found(listing),
        facts: { fullListingRead: true },
      },
    ],
    failures: [
      {
        url: listing.url,
        reason: "Apply button requires signing in.",
        needsYou: true,
      },
    ],
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  const row = createSearchSourcesStore(store)
    .list({})
    .rows.find((entry) => entry.sourceId === "1");
  expect(row).toMatchObject({
    state: "done",
    failedReads: 0,
    fullReads: 1,
  });
  expect(sites.get(1)?.health).toBe("healthy");
  expect(access.pending(1)).toBe(false);
  expect(store.sql("SELECT count(*) AS n FROM needs_you").get()).toEqual({
    n: 0,
  });
});

test("restarting a running search leaves settled partial and needs_you sources settled, retries only failed and unfinished sources, and keepReading still continues partial progress", async () => {
  const { runner, engine, context, store } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://partial.example/jobs" });
  sites.add({ text: "https://needs-you.example/jobs" });
  sites.add({ text: "https://failed.example/jobs" });
  sites.add({ text: "https://unfinished.example/jobs" });
  context.sources = sites.enabled().map(jobSiteTarget);
  const [partialId, needsYouId, failedId, unfinishedId] = context.sources.map(
    (source) => source.id,
  ) as [string, string, string, string];
  const unfinished =
    deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
  type Phase = "initial" | "restart" | "keep_reading";
  let phase: Phase = "initial";
  const collectedByPhase: Record<Phase, string[]> = {
    initial: [],
    restart: [],
    keep_reading: [],
  };
  let partialPageLogRestored = 0;

  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((row) => ({
        ...found(row),
        company: `Employer ${row.sourceId}`,
        sourceJobId: row.url.split("/").at(-1)!,
      })),
      failures: [],
    }),
  );
  engine.collectSource.mockImplementation(({ target, pageLog, onCards }) => {
    collectedByPhase[phase].push(target.id);
    if (target.id === partialId) {
      if (phase === "initial") {
        pageLog?.record(target.startingUrl, target.startingUrl, [
          `https://${partialId}.example/jobs/1`,
        ]);
        return Promise.resolve({
          cards: [card(partialId)],
          complete: false,
          pagesRead: 1,
          notes: ["Stopped early after reading the first page."],
        });
      }
      partialPageLogRestored = pageLog?.links(target.startingUrl)?.length ?? 0;
      return Promise.resolve({
        cards: [
          card(partialId),
          {
            ...card(partialId),
            url: `https://${partialId}.example/jobs/two`,
            sourceJobId: "two",
            title: "Backend Engineer II",
          },
        ],
        complete: true,
        pagesRead: 2,
        notes: [],
      });
    }
    if (target.id === needsYouId) {
      return Promise.resolve({
        cards: [],
        complete: false,
        needsYou: true,
        blockedBy: "sign_in",
        pagesRead: 0,
        notes: ["Sign in to continue."],
      });
    }
    if (target.id === failedId) {
      if (phase === "initial") {
        return Promise.resolve({
          cards: [],
          complete: false,
          cutShort: true,
          pagesRead: 0,
          notes: ["Temporary site outage."],
        });
      }
      return Promise.resolve({
        cards: [card(failedId)],
        complete: true,
        pagesRead: 1,
        notes: [],
      });
    }
    if (target.id === unfinishedId) {
      if (phase === "initial") return unfinished.promise;
      const next = card(unfinishedId);
      return (onCards?.([next]) ?? Promise.resolve()).then(() => ({
        cards: [next],
        complete: true,
        pagesRead: 1,
        notes: [],
      }));
    }
    return Promise.resolve({
      cards: [],
      complete: true,
      pagesRead: 0,
      notes: [],
    });
  });

  const started = await runner.start({
    depth: "thorough",
    postedWithin: "any",
  });
  const sourcesStore = createSearchSourcesStore(store);
  await vi.waitFor(() => {
    expect(sourcesStore.get(started.id, partialId)?.state).toBe("partial");
    expect(sourcesStore.get(started.id, needsYouId)?.state).toBe("needs_you");
    expect(sourcesStore.get(started.id, failedId)?.state).toBe("failed");
    expect(store.searches.get(started.id)?.sourcesDone).toBe(3);
  });
  // Settled partial and needs_you keep progress without fabricating failures.
  expect(sourcesStore.failure(started.id, partialId)).toBeNull();
  expect(sourcesStore.failure(started.id, needsYouId)).toBeNull();
  expect(sourcesStore.failure(started.id, failedId)).toBe(
    "Temporary site outage.",
  );
  expect(
    sourcesStore
      .pageLog(started.id, partialId)
      .links(context.sources[0]!.startingUrl),
  ).toEqual([`https://${partialId}.example/jobs/1`]);

  // Simulate process quit while `unfinishedId` is still running.
  runner.suspend();
  unfinished.resolve({ cards: [], complete: false, pagesRead: 0, notes: [] });
  expect(store.searches.get(started.id)).toMatchObject({
    state: "running",
    sourcesDone: 3,
  });

  // Restarted runner resumes the running search.
  phase = "restart";
  const restarted = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(restarted);
  await vi.waitFor(() => {
    expect(store.searches.get(started.id)?.state).toBe("done");
  });
  await finished(restarted);

  // Only `failed` and `unfinished` ran on restart; settled `partial` and
  // `needs_you` were never reopened or re-collected.
  expect(collectedByPhase.restart.toSorted()).toEqual(
    [failedId, unfinishedId].toSorted(),
  );
  expect(sourcesStore.get(started.id, partialId)?.state).toBe("partial");
  expect(sourcesStore.get(started.id, needsYouId)?.state).toBe("needs_you");
  expect(sourcesStore.get(started.id, failedId)?.state).toBe("done");
  expect(sourcesStore.get(started.id, unfinishedId)?.state).toBe("done");
  expect(store.searches.get(started.id)).toMatchObject({
    state: "done",
    sourcesTotal: 4,
    sourcesDone: 4,
  });

  // Explicit keepReading still continues the partial source with preserved progress.
  phase = "keep_reading";
  await restarted.keepReading();
  await finished(restarted);
  expect(collectedByPhase.keep_reading).toEqual([partialId]);
  expect(partialPageLogRestored).toBe(1);
  expect(store.listJobs({ stage: "found" }).rows).toHaveLength(4);
});

test("rate-limited HTTP 429 listing reads are requeued losslessly after unrelated hosts advance, and settle cleanly if still rate-limited", async () => {
  const { runner, engine, context, store } = setup();
  const sources = context.sources.slice(0, 2);
  context.sources = sources;
  const limitedCard: ListingCard = {
    ...card(sources[0]!.id, "Limited Engineer"),
    url: `https://${sources[0]!.id}.example/jobs/limited-role`,
  };
  const stubbornCard: ListingCard = {
    ...card(sources[0]!.id, "Stubborn Engineer"),
    url: `https://${sources[0]!.id}.example/jobs/stubborn-role`,
  };
  const healthyCard: ListingCard = {
    ...card(sources[1]!.id, "Healthy Engineer"),
    url: `https://${sources[1]!.id}.example/jobs/healthy-role`,
  };
  engine.collectSource.mockImplementation(({ target }) =>
    Promise.resolve({
      cards:
        target.id === sources[0]!.id
          ? [limitedCard, stubbornCard]
          : [healthyCard],
      pagesRead: 1,
      complete: true,
      notes: [],
    }),
  );
  const attempts = new Map<string, number>();
  const readOrder: string[] = [];
  engine.readListings.mockImplementation(({ cards, lane }) => {
    expect(lane).toBe("http");
    const jobs = [];
    const failures = [];
    for (const item of cards) {
      const count = (attempts.get(item.url) ?? 0) + 1;
      attempts.set(item.url, count);
      readOrder.push(`${item.url}#${count}`);
      if (item.url === limitedCard.url && count === 1) {
        failures.push({
          url: item.url,
          reason: "Listing read returned HTTP 429.",
          rateLimited: true,
          retryAfterMs: 2_000,
          pacingHost: "one.example",
        });
      } else if (item.url === stubbornCard.url) {
        failures.push({
          url: item.url,
          reason: "Listing read returned HTTP 429.",
          rateLimited: true,
          retryAfterMs: 3_600_000,
          pacingHost: "one.example",
        });
      } else {
        jobs.push({
          ...found(item),
          facts: { fullListingRead: true },
        });
      }
    }
    return Promise.resolve({ jobs, failures });
  });

  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);

  // Unrelated source finished during the first pass; rate-limited cards were
  // requeued for a second HTTP pass (never pushed to browser or silently dropped).
  expect(readOrder.indexOf(`${healthyCard.url}#1`)).toBeLessThan(
    readOrder.indexOf(`${limitedCard.url}#2`),
  );
  expect(attempts.get(limitedCard.url)).toBe(2);
  expect(attempts.get(stubbornCard.url)).toBe(2);
  expect(attempts.get(healthyCard.url)).toBe(1);

  // The recovered listing and the healthy listing are both saved; the
  // persistently rate-limited listing settles honestly without wedging.
  expect(
    store
      .listJobs({ stage: "found" })
      .rows.map((job) => store.getJob(job.id)?.url)
      .toSorted(),
  ).toEqual([healthyCard.url, limitedCard.url].toSorted());

  const rows = createSearchSourcesStore(store).list({}).rows;
  const sourceOne = rows.find((row) => row.sourceId === sources[0]!.id);
  const sourceTwo = rows.find((row) => row.sourceId === sources[1]!.id);
  expect(sourceTwo).toMatchObject({ state: "done", failedReads: 0, found: 1 });
  expect(sourceOne).toMatchObject({
    state: "partial",
    failedReads: 1,
    found: 1,
  });
  expect(sourceOne?.message).toContain(
    "Host one.example remained rate-limited after in-run requeue; scheduled for durable continuation after 1h (or manual Keep reading)",
  );
  expect(sourceOne?.message).not.toContain("deferred for retry");
  const continuations =
    createSearchSourcesStore(store).pendingRateLimitContinuations();
  expect(continuations).toHaveLength(1);
  expect(continuations[0]).toMatchObject({
    sourceId: sources[0]!.id,
    pacingHost: "one.example",
    urls: [stubbornCard.url],
  });
});

test("an active search scores newly found jobs and startup scoreUnscored never drains legacy fit_stale=3 rows", async () => {
  const { runner, engine, context, store } = setup();
  context.sources = context.sources.slice(0, 1);
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  // Seed legacy scorer-stale found rows sitting in fit_stale=3.
  const staleIds = seedBacklog(store, 5, "Earlier cached listing.");
  store.setFit(
    staleIds.map((id, i) => ({
      id,
      score: 90 - i,
      summary: "Pre-v18 score",
      reasons: [],
      gaps: [],
    })),
  );
  store.sql("UPDATE jobs SET fit_stale=3 WHERE stage='found'").run();

  const newCard = card(context.sources[0]!.id, "Brand New Role");
  engine.collectSource.mockResolvedValue({
    cards: [newCard],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  engine.readListings.mockResolvedValue({
    jobs: [{ ...found(newCard), facts: { fullListingRead: true } }],
    failures: [],
  });

  await runner.start({ depth: "thorough", postedWithin: "any" });
  await finished(runner);

  // Active search scored ONLY the newly discovered job, never starved by fit_stale=3.
  const searchFitIds = engine.fitJobs.mock.calls.flatMap(([input]) =>
    input.jobs.map((job) => job.id),
  );
  expect(searchFitIds).toHaveLength(1);
  expect(staleIds).not.toContain(searchFitIds[0]);

  // Startup/default scoreUnscored drains only READY_FOR_FIT rows and never drains fit_stale=3.
  engine.fitJobs.mockClear();
  expect(await runner.scoreUnscored()).toBe(0);
  expect(engine.fitJobs).not.toHaveBeenCalled();
  expect(store.unscoredJobIds(20)).toEqual([]);
});

test("prioritizeFit promotes and scores only requested viewport IDs without waking a full-DB sweep of view-deferred rows", async () => {
  const { runner, engine, context, store } = setup();
  const initial = fitContextFingerprints(context);
  store.syncFitContext(initial.fingerprint, initial.scoringFingerprint);
  const ids = seedBacklog(store, 60, "Complete listing: requires SQL.");
  store.setFit(
    ids.map((id, index) => ({
      id,
      score: 90 - (index % 20),
      summary: "Earlier fit",
      reasons: [],
      gaps: [],
    })),
  );
  // Profile edit marks all found rows as view-deferred (fit_stale=4).
  context.profile.headline = "Principal Data Engineer";
  expect(await runner.scoreUnscored()).toBe(0);
  expect(engine.fitJobs).not.toHaveBeenCalled();
  expect(store.unscoredJobIds(100)).toEqual([]);
  expect(runner.status()).toMatchObject({ fitChecking: 0, fitRechecking: 0 });

  // Prioritizing a small viewport window promotes and scores ONLY those requested IDs.
  const viewport = [ids[10]!, ids[11]!, ids[12]!];
  runner.prioritizeFit(viewport);
  expect(await runner.scoreUnscored()).toBe(viewport.length);
  const scoredIds = engine.fitJobs.mock.calls.flatMap(([input]) =>
    input.jobs.map((job) => job.id),
  );
  expect(scoredIds).toEqual(viewport);
  // All other 57 found rows remain view-deferred (fit_stale=4) and untouched.
  for (const id of ids) {
    const row = store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
      fit_stale: number;
    };
    expect(row.fit_stale).toBe(viewport.includes(id) ? 0 : 4);
  }
  expect(store.unscoredJobIds(100)).toEqual([]);
});

test("a 429 retry keeps pending jobs from a completed directory and drops vanished root cards", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const { runner, engine, context, store } = setup();
    const target = context.sources[0]!;
    context.sources = [target];
    const index = target.startingUrl + "departments";
    const redirect = card(target.id);
    const stale = { ...redirect, url: target.startingUrl + "old" };
    const role = { ...redirect, url: index + "/staff" };
    let retry = false;
    engine.collectSource.mockImplementation(({ target, navigation, lane }) => {
      const result = { pagesRead: 1, complete: true, notes: [] };
      if (target.startingUrl !== index)
        return Promise.resolve({
          ...result,
          cards: retry ? [redirect] : [redirect, stale],
        });
      if (lane === "http")
        return Promise.resolve({
          ...result,
          cards: [],
          complete: false,
          requiresBrowser: true,
        });
      navigation?.save(index, {
        currentUrl: index,
        visitedUrls: [index],
        collected: 1,
        stepCount: 1,
        savedAt: now,
        outcome: result,
      });
      return Promise.resolve({ ...result, cards: [role] });
    });
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: retry ? cards.map(found) : [],
        indexes: cards
          .filter((c) => c.url === redirect.url)
          .map((c) => ({ requestedUrl: c.url, indexUrl: index })),
        failures: retry
          ? []
          : cards
              .filter((c) => c.url !== redirect.url)
              .map(({ url }) => ({
                url,
                reason: "HTTP 429",
                rateLimited: true,
                retryAfterMs: 15_000,
              })),
      }),
    );
    const first = await runner.start({ postedWithin: "any" });
    await finished(runner);
    const rows = createSearchSourcesStore(store);
    expect(rows.navigation(first.id, target.id, index)?.outcome?.complete).toBe(
      true,
    );
    expect(rows.pendingRateLimitContinuations()[0]?.urls).toEqual(
      expect.arrayContaining([role.url, stale.url]),
    );
    retry = true;
    engine.readListings.mockClear();
    await vi.advanceTimersByTimeAsync(16_000);
    await vi.waitFor(() => expect(store.stageCounts().found).toBe(1));
    expect(
      engine.readListings.mock.calls.flatMap(([i]) =>
        i.cards.map((c) => c.url),
      ),
    ).toEqual([role.url]);
    expect(rows.pendingRateLimitContinuations()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("429 timers retire edited, disabled and removed sites without starting a search", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const { runner, engine, context, store } = setup();
    const sites = createJobSitesStore(store);
    const ids = ["edited", "disabled", "removed"].map(
      (name) =>
        sites.add({ text: `https://${name}.example/jobs` }).firstAddedId!,
    );
    context.sources = sites.enabled().map(jobSiteTarget);
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: [],
        failures: cards.map(({ url }) => ({
          url,
          reason: "HTTP 429",
          rateLimited: true,
          retryAfterMs: 10_000,
        })),
      }),
    );
    const first = await runner.start({ postedWithin: "any" });
    await finished(runner);
    const rows = createSearchSourcesStore(store);
    expect(rows.pendingRateLimitContinuations()).toHaveLength(3);
    sites.update({ id: ids[0]!, url: "https://replacement.example/jobs" });
    sites.update({ id: ids[1]!, enabled: false });
    sites.remove(ids[2]!);
    context.sources = sites.enabled().map(jobSiteTarget);
    engine.collectSource.mockClear();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(rows.pendingRateLimitContinuations()).toEqual([]);
    expect(runner.status().search?.id).toBe(first.id);
    expect(engine.collectSource).not.toHaveBeenCalled();
    expect(rows.cardQueue(first.id).take(String(ids[0]), 2)).toEqual([
      expect.objectContaining({ url: card(String(ids[0])).url }),
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("persistent HTTP 429 detail reads automatically continue at retryAfterMs, survive unrelated searches, and recover across runner restarts", async () => {
  const traceDir = mkdtempSync(path.join(tmpdir(), "nestor-429-trace-"));
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = traceDir;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
    const { runner, engine, context, store } = setup();
    const sources = context.sources.slice(0, 2);
    context.sources = sources;
    const stubbornCard: ListingCard = {
      ...card(sources[0]!.id, "Stubborn Role"),
      url: `https://${sources[0]!.id}.example/jobs/stubborn`,
    };
    const healthyCard: ListingCard = {
      ...card(sources[1]!.id, "Healthy Role"),
      url: `https://${sources[1]!.id}.example/jobs/healthy`,
    };
    engine.collectSource.mockImplementation(({ target }) =>
      Promise.resolve({
        cards: target.id === sources[0]!.id ? [stubbornCard] : [healthyCard],
        pagesRead: 1,
        complete: true,
        notes: [],
      }),
    );

    let hostRecovered = false;
    const readAttempts = new Map<string, number>();
    engine.readListings.mockImplementation(({ cards }) => {
      const jobs = [];
      const failures = [];
      for (const item of cards) {
        readAttempts.set(item.url, (readAttempts.get(item.url) ?? 0) + 1);
        if (item.url === stubbornCard.url && !hostRecovered) {
          failures.push({
            url: item.url,
            reason: "Listing read returned HTTP 429.",
            rateLimited: true,
            retryAfterMs: 30_000,
            pacingHost: "one.example",
          });
        } else {
          jobs.push({ ...found(item), facts: { fullListingRead: true } });
        }
      }
      return Promise.resolve({ jobs, failures });
    });

    await runner.start({ depth: "thorough", postedWithin: "any" });
    await vi.waitFor(() => expect(runner.status().search?.state).toBe("done"));

    const searchSources = createSearchSourcesStore(store);
    const firstSearchId = runner.status().search!.id;
    expect(searchSources.get(firstSearchId, sources[1]!.id)?.state).toBe(
      "done",
    );
    expect(searchSources.get(firstSearchId, sources[0]!.id)?.state).toBe(
      "partial",
    );
    expect(searchSources.cardUrls(firstSearchId, sources[0]!.id)).toEqual([
      stubbornCard.url,
    ]);
    expect(searchSources.pendingRateLimitContinuations()).toHaveLength(1);

    // Running an unrelated search on source two before retryAt must NOT prune source one's state.
    context.sources = [sources[1]!];
    await runner.start({ depth: "thorough", postedWithin: "any" });
    await vi.waitFor(() =>
      expect(runner.status().search?.id).not.toBe(firstSearchId),
    );
    await vi.waitFor(() => expect(runner.status().search?.state).toBe("done"));
    expect(searchSources.cardUrls(firstSearchId, sources[0]!.id)).toEqual([
      stubbornCard.url,
    ]);
    expect(searchSources.pendingRateLimitContinuations()).toHaveLength(1);

    // Simulate a restart before retryAt: the new runner loads the durable continuation on startup.
    runner.suspend();
    hostRecovered = true;
    const restarted = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);

    // Advance to the host's retry time: continuation runs automatically and settles source one.
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() =>
      expect(searchSources.pendingRateLimitContinuations()).toEqual([]),
    );
    await vi.waitFor(() =>
      expect(restarted.status().search?.state).toBe("done"),
    );
    const continuedSearchId = restarted.status().search!.id;
    expect(searchSources.get(continuedSearchId, sources[0]!.id)).toMatchObject({
      state: "done",
      failedReads: 0,
    });
    expect(
      store
        .listJobs({ stage: "found" })
        .rows.map((job) => store.getJob(job.id)?.url)
        .toSorted(),
    ).toEqual([healthyCard.url, stubbornCard.url].toSorted());
    // Unrelated healthy card was never re-read during the rate-limited continuation.
    expect(readAttempts.get(stubbornCard.url)).toBe(3);

    const traceEvents = readFileSync(
      path.join(traceDir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const scheduled = traceEvents.find(
      (ev) => ev.event === "search_rate_limit_continuation_scheduled",
    );
    expect(scheduled).toMatchObject({
      event: "search_rate_limit_continuation_scheduled",
      kind: "site_http_429",
      searchId: firstSearchId,
      sourceId: sources[0]!.id,
      host: "one.example",
      remainingCount: 1,
    });
    expect(scheduled?.retryAt).toBeGreaterThanOrEqual(
      Date.parse("2026-11-30T12:00:30.000Z"),
    );
    const resumed = traceEvents.find(
      (ev) => ev.event === "search_rate_limit_continuation_resumed",
    );
    expect(resumed).toMatchObject({
      event: "search_rate_limit_continuation_resumed",
      kind: "site_http_429",
      searchId: continuedSearchId,
      continuedFromSearchId: firstSearchId,
      sourceId: sources[0]!.id,
      host: "one.example",
      retryAt: scheduled?.retryAt,
      remainingCount: 0,
      settledCount: 1,
      state: "done",
    });
    expect(resumed?.resumedAt).toBeGreaterThanOrEqual(
      scheduled?.retryAt as number,
    );
  } finally {
    vi.useRealTimers();
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    rmSync(traceDir, { recursive: true, force: true });
  }
});

test("fit-queue keeps prompt prefix warm and fans out subsequent batches when a batch returns updates despite omitting one job ID", async () => {
  const { engine, context, store } = setup();
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    fitRequests: () => 4,
  });
  runners.push(runner);
  const initial = fitContextFingerprints(context);
  store.syncFitContext(initial.fingerprint, initial.scoringFingerprint);
  const ids = seedBacklog(store, 120, LONG_LISTING);

  const open: {
    ids: number[];
    prefixWarm: boolean;
    answer: (omitLast?: boolean) => void;
  }[] = [];
  engine.fitJobs.mockImplementation(async ({ jobs, prefixWarm }) => {
    const batchIds = jobs.map(({ id }) => id);
    const gate = deferred<boolean>();
    open.push({
      ids: batchIds,
      prefixWarm: Boolean(prefixWarm),
      answer: (omitLast = false) => gate.resolve(omitLast),
    });
    const omitLast = await gate.promise;
    const returned = omitLast ? batchIds.slice(0, -1) : batchIds;
    return returned.map((id) => ({
      id,
      score: 76,
      summary: "Scored fit",
      reasons: [],
      gaps: [],
    }));
  });

  const pass = runner.scoreUnscored();
  // First batch warms the prefix alone (prefixWarm: false).
  await vi.waitFor(() => expect(open).toHaveLength(1));
  expect(open[0]!.prefixWarm).toBe(false);
  const omittedId = open[0]!.ids.at(-1)!;
  expect(open[0]!.ids.length).toBeGreaterThan(1);

  // Return all updates EXCEPT 1 omitted ID: prefix must still warm so the next
  // wave fans out to all 4 slots in parallel with prefixWarm: true!
  open.shift()!.answer(true);
  await vi.waitFor(() => expect(open).toHaveLength(4));
  expect(open.every((call) => call.prefixWarm)).toBe(true);

  while (open.length > 0) {
    for (const call of open.splice(0)) call.answer(false);
    await yieldTurn();
  }
  await pass;
  // The single omitted job stays unscored for retry while all other 119 jobs succeeded.
  expect(store.unscoredJobIds(200)).toEqual([omittedId]);
  expect(
    ids
      .filter((id) => id !== omittedId)
      .every((id) => store.getJob(id)?.fitScore === 76),
  ).toBe(true);
});

test("restarting while a running search already settled one source as partial with a persisted HTTP 429 continuation resumes cleanly and settles after retryAt", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let reopened: JobStore | null = null;
  try {
    vi.setSystemTime(new Date("2026-12-01T02:00:00.000Z"));
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-resume-partial429-"));
    const file = path.join(dir, "job-finder.sqlite");
    const store = openJobStore(file);
    stores.push(store);
    const { engine, context } = setup();
    const sources = context.sources.slice(0, 2);
    context.sources = sources;
    const rateLimitedCard: ListingCard = {
      ...card(sources[0]!.id, "Senior Platform Engineer"),
      url: "https://one.example/jobs/rate-limited-1",
    };
    const healthyCard: ListingCard = {
      ...card(sources[1]!.id, "Senior Backend Engineer"),
      url: "https://two.example/jobs/healthy-1",
    };
    let rateLimitHostOne = true;
    let holdFit = true;

    engine.collectSource.mockImplementation(({ target }) =>
      Promise.resolve({
        cards: target.id === sources[0]!.id ? [rateLimitedCard] : [healthyCard],
        pagesRead: 1,
        complete: true,
        notes: [],
      }),
    );
    engine.readListings.mockImplementation(({ cards }) => {
      const jobs: FoundJob[] = [];
      const failures: Array<{
        url: string;
        reason: string;
        rateLimited?: boolean;
        retryAfterMs?: number;
        pacingHost?: string;
      }> = [];
      for (const item of cards) {
        if (item.url === rateLimitedCard.url && rateLimitHostOne) {
          failures.push({
            url: item.url,
            reason: "HTTP 429 Too Many Requests",
            rateLimited: true,
            retryAfterMs: 25_000,
            pacingHost: "one.example",
          });
        } else {
          jobs.push({ ...found(item), facts: { fullListingRead: true } });
        }
      }
      return Promise.resolve({ jobs, failures });
    });
    engine.fitJobs.mockImplementation(async ({ jobs, signal }) => {
      if (holdFit) {
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("Search interrupted")),
            { once: true },
          ),
        );
      }
      return jobs.map((job) => ({
        id: job.id,
        score: 85,
        summary: "Good match.",
        reasons: [],
        gaps: [],
      }));
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);
    const started = await runner.start({
      depth: "thorough",
      postedWithin: "any",
    });

    // Wait until host one settled partial with its durable continuation row while
    // the search itself is still "running" (waiting on fitJobs).
    const sourceStore = createSearchSourcesStore(store);
    await vi.waitFor(() => {
      expect(sourceStore.get(started.id, sources[0]!.id)?.state).toBe(
        "partial",
      );
      expect(sourceStore.pendingRateLimitContinuations()).toHaveLength(1);
      expect(store.searches.get(started.id)?.state).toBe("running");
    });

    // Simulate quit + restart BEFORE the search finished and BEFORE retryAt.
    runner.suspend();
    await yieldTurn();
    store.close();
    stores.splice(stores.indexOf(store), 1);

    reopened = openJobStore(file);
    stores.push(reopened);
    holdFit = false;
    rateLimitHostOne = false;

    const restarted = createJobSearchRunner({
      store: reopened,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(restarted);

    // Resuming the interrupted search must NOT crash on host one's deferred card.
    await vi.waitFor(() => {
      expect(reopened!.searches.get(started.id)?.state).toBe("done");
    });
    expect(reopened.searches.get(started.id)?.error).toBeNull();
    expect(
      createSearchSourcesStore(reopened).pendingRateLimitContinuations(),
    ).toHaveLength(1);

    // Advance past retryAt: durable continuation resumes and settles host one cleanly.
    await vi.advanceTimersByTimeAsync(26_000);
    await vi.waitFor(() => {
      expect(
        createSearchSourcesStore(reopened!).pendingRateLimitContinuations(),
      ).toEqual([]);
      expect(reopened!.findKnownUrls([rateLimitedCard.url])).toEqual([
        rateLimitedCard.url,
      ]);
    });
  } finally {
    vi.useRealTimers();
    if (reopened) {
      const idx = stores.indexOf(reopened);
      if (idx >= 0) stores.splice(idx, 1);
      reopened.close();
    }
  }
});

test("fresh searches start directly in the browser lane when job_sites.lane is persisted as 'browser'", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  const browserSiteId = sites.add({
    text: "https://landing.example.test/jobs",
  }).firstAddedId!;
  const autoSiteId = sites.add({
    text: "https://static.example.test/jobs",
  }).firstAddedId!;
  sites.record(browserSiteId, { lane: "browser" });
  context.sources = sites.enabled().map(jobSiteTarget);

  const lanesBySite = new Map<string, string[]>();
  engine.collectSource.mockImplementation(({ target, lane }) => {
    const list = lanesBySite.get(target.id) ?? [];
    list.push(lane);
    lanesBySite.set(target.id, list);
    return Promise.resolve({
      cards: [card(target.id)],
      pagesRead: 1,
      complete: true,
      notes: [],
    });
  });

  await runner.start({ postedWithin: "any" });
  await finished(runner);

  // Persisted browser-lane site skips HTTP entirely; auto-lane site tries HTTP first.
  expect(lanesBySite.get(String(browserSiteId))).toEqual(["browser"]);
  expect(lanesBySite.get(String(autoSiteId))).toEqual(["http"]);
});

test("source summary accounts for outside_window cards and reconciles persisted counts ahead of collector commentary", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  const siteId = sites.add({
    text: "https://datadog.example.test/careers",
  }).firstAddedId!;
  context.sources = sites.enabled().map(jobSiteTarget);

  const oldDate = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const recentDate = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const cards: ListingCard[] = [
    {
      ...card(String(siteId)),
      url: "https://datadog.example.test/jobs/recent-1",
      title: "Staff Software Engineer",
      postedAt: recentDate,
    },
    {
      ...card(String(siteId)),
      url: "https://datadog.example.test/jobs/old-1",
      title: "Old Engineer 1",
      postedAt: oldDate,
    },
    {
      ...card(String(siteId)),
      url: "https://datadog.example.test/jobs/old-2",
      title: "Old Engineer 2",
      postedAt: oldDate,
    },
    {
      ...card(String(siteId)),
      url: "https://datadog.example.test/jobs/old-3",
      title: "Old Engineer 3",
      postedAt: oldDate,
    },
  ];
  engine.collectSource.mockResolvedValue({
    cards,
    pagesRead: 1,
    complete: true,
    notes: ["Finished with 0 saved jobs on landing."],
  });
  engine.readListings.mockImplementation(({ cards: readCards }) =>
    Promise.resolve({
      jobs: readCards.map((c) => ({ ...found(c), postedAt: recentDate })),
      failures: [],
    }),
  );

  const started = await runner.start({ postedWithin: "month" });
  await finished(runner);

  const row = createSearchSourcesStore(store).get(started.id, String(siteId));
  expect(row).toMatchObject({
    state: "done",
    cards: 4,
    related: 1,
    unrelated: 0,
    seen: 0,
    found: 1,
    added: 1,
  });
  expect(row?.message).toContain(
    "4 listings; 1 related; 0 unrelated; 0 already seen; 3 older than your 30-day filter.",
  );
  expect(row?.message).toContain("Persisted: 1 read; 1 added.");
  expect(row?.message).toContain(
    "Collector note: Finished with 0 saved jobs on landing.",
  );
});

test("non-auth partial stop never creates a sign_in needs_you card, and open sign_in cards auto-resolve when a later search succeeds", async () => {
  const { runner, engine, store, context, onSourceAccessRequested, onSourceCheck } = setup();
  const sites = createJobSitesStore(store);
  const access = createSourceAccessStore(store);
  const siteId = sites.add({
    text: "https://board.example.test/openings",
  }).firstAddedId!;
  context.sources = sites.enabled().map(jobSiteTarget);

  // 1) A partial/stopped-early run with needsYou=true but NO blockedBy='sign_in' must NOT create a sign_in card.
  engine.collectSource.mockResolvedValueOnce({
    cards: [card(String(siteId))],
    pagesRead: 1,
    complete: false,
    needsYou: true,
    notes: ["Stopped early after reading 18 listings on this site."],
  });
  const first = await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(
    createSearchSourcesStore(store).get(first.id, String(siteId))?.state,
  ).toBe("partial");
  expect(access.pending(siteId)).toBe(false);
  expect(sites.get(siteId)?.health).not.toBe("needs_sign_in");
  expect(onSourceAccessRequested).not.toHaveBeenCalled();

  // 2) An explicit auth_required / blockedBy='sign_in' creates a sign_in card.
  const needsSignIn = vi.fn();
  onSourceCheck.mockReturnValueOnce(needsSignIn);
  engine.collectSource.mockResolvedValueOnce({
    cards: [],
    pagesRead: 0,
    complete: false,
    needsYou: true,
    blockedBy: "sign_in",
    notes: ["Sign in required to view postings."],
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(access.pending(siteId)).toBe(true);
  expect(sites.get(siteId)?.health).toBe("needs_sign_in");
  const signal = engine.collectSource.mock.calls[1]![0].signal;
  const [ticket] = createApplicationStore(store).needsYou.list({
    group: "sites",
  }).rows;
  expect(onSourceAccessRequested).toHaveBeenCalledExactlyOnceWith(
    siteId,
    ticket!.id,
    signal,
    context.sources[0]!.startingUrl,
  );
  expect(onSourceCheck).toHaveBeenLastCalledWith(siteId, context.sources[0]!.startingUrl, signal);
  expect(needsSignIn).toHaveBeenCalledExactlyOnceWith("sign_in");
  expect(signal.aborted).toBe(true);

  // 3) A subsequent successful search auto-resolves the open sign_in card.
  const resolved = vi.fn(() => access.pending(siteId));
  onSourceCheck.mockReturnValueOnce(resolved);
  engine.collectSource.mockResolvedValueOnce({
    cards: [
      {
        ...card(String(siteId)),
        url: "https://board.example.test/openings/fresh-2",
      },
    ],
    pagesRead: 1,
    complete: true,
    notes: [],
  });
  await runner.start({ postedWithin: "any" });
  await finished(runner);
  expect(access.pending(siteId)).toBe(false);
  expect(sites.get(siteId)?.health).toBe("healthy");
  expect(onSourceAccessRequested).toHaveBeenCalledOnce();
  expect(resolved).toHaveBeenCalledExactlyOnceWith("resolved");
  expect(resolved).toHaveReturnedWith(false);
});

test("Profile/Search Goals edits defer previously viewed found jobs (fit_stale=4) without rescoring them while Find Jobs is hidden until a fresh prioritizeFit arrives", async () => {
  let profileHeadline = "Senior TypeScript Engineer";
  const { engine, store, context } = setup();
  const baseRead = context.profile;
  const freshRunner = createJobSearchRunner({
    store,
    engine,
    readContext: () =>
      Promise.resolve({
        ...context,
        profile: { ...baseRead, headline: profileHeadline },
      }),
  });
  runners.push(freshRunner);

  // Seed 2 distinct already-scored found jobs at the current fingerprint.
  const seededIds = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...found(card("one")),
        title: "Staff Database Engineer",
        company: "Acme One",
        url: "https://one.example/jobs/cached-1",
      },
      {
        ...found(card("two")),
        title: "Principal Systems Engineer",
        company: "Acme Two",
        url: "https://two.example/jobs/cached-2",
      },
    ],
  }).added;
  expect(seededIds).toHaveLength(2);
  // Sync initial fingerprint cleanly, then score the 2 found jobs.
  await freshRunner.scoreUnscored();
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  engine.fitJobs.mockClear();

  // User views Find Jobs, then navigates to Profile/Search Goals (which clears visibleIds via prioritizeFit([])).
  freshRunner.prioritizeFit(seededIds);
  freshRunner.prioritizeFit([]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(engine.fitJobs).not.toHaveBeenCalled();

  // Now edit Profile headline -> fingerprint changes, found rows become fit_stale = 4 (deferred, $0 on edit).
  profileHeadline = "Principal Distributed Systems Engineer";
  const scored = await freshRunner.scoreUnscored();
  expect(scored).toBe(0);
  expect(engine.fitJobs).not.toHaveBeenCalled();
  for (const id of seededIds) {
    const row = store
      .sql("SELECT fit_stale FROM jobs WHERE id = ?")
      .get(id) as { fit_stale: number };
    expect(row.fit_stale).toBe(4);
  }

  // Only a fresh prioritizeFit call on returning to Find Jobs promotes and scores the visible subset.
  freshRunner.prioritizeFit([seededIds[0]!]);
  await vi.waitFor(() => {
    expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  });
  const firstRow = store
    .sql("SELECT fit_stale FROM jobs WHERE id = ?")
    .get(seededIds[0]!) as { fit_stale: number };
  const secondRow = store
    .sql("SELECT fit_stale FROM jobs WHERE id = ?")
    .get(seededIds[1]!) as { fit_stale: number };
  expect(firstRow.fit_stale).toBe(0);
  expect(secondRow.fit_stale).toBe(4);
});

test("first fresh search wave dispatches a fast 2-job lead batch immediately to warm the prefix before fanning out remaining jobs", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { context, engine, store } = setup();
  const ids = seedBacklog(store, 40, LONG_LISTING);
  const controller = new AbortController();
  const model = scriptedFit(engine);
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
  );
  try {
    // Enqueueing a fresh wave dispatches a 2-job cold lead batch immediately (0ms wait).
    queue.enqueue(ids.slice(0, 6));
    await vi.advanceTimersByTimeAsync(0);
    expect(model.open).toHaveLength(1);
    expect(model.open[0]!.ids).toEqual(ids.slice(0, 2));
    expect(engine.fitJobs.mock.calls[0]![0].prefixWarm).toBe(false);

    // More jobs arrive while the 2-job lead batch is warming the prefix.
    queue.enqueue(ids.slice(6));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(model.open).toHaveLength(1);

    // Completing the 2-job lead batch warms the prefix and immediately fans out full batches in parallel.
    model.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.open).toHaveLength(4);
    expect(
      engine.fitJobs.mock.calls.slice(1).every(([input]) => input.prefixWarm),
    ).toBe(true);
    expect(model.open[0]!.ids.length).toBeGreaterThan(2);

    const drain = queue.drain();
    while (model.open.length) {
      model.answerAll();
      await vi.advanceTimersByTimeAsync(0);
    }
    await drain;
    expect(queue.scored).toBe(ids.length);
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});

test("a newly started search wires current visibleIds into its fit queue immediately", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { engine, runner, store } = setup();
  const holdSource =
    deferred<Awaited<ReturnType<JobSearchEngine["collectSource"]>>>();
  const seeded = seedBacklog(store, 4, "Complete listing: requires SQL.");
  const visibleId = seeded[2]!;
  engine.collectSource.mockImplementation(() => holdSource.promise);
  const model = scriptedFit(engine);

  try {
    // Set visibleIds BEFORE starting the search.
    runner.prioritizeFit([visibleId]);
    await runner.start({ depth: "quick", postedWithin: "any" });
    await vi.advanceTimersByTimeAsync(0);

    // Visible row dispatches immediately at search start ahead of non-visible unscored rows,
    // without waiting on any partial-batch timer.
    expect(model.open).toHaveLength(1);
    expect(model.open[0]!.ids[0]).toBe(visibleId);

    holdSource.resolve({ cards: [], pagesRead: 1, complete: true, notes: [] });
    model.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    while (model.open.length) {
      model.answerAll();
      await vi.advanceTimersByTimeAsync(0);
    }
    await finished(runner);
  } finally {
    vi.useRealTimers();
  }
});

test("streamed readInBrowser detail reads run while the same host holds its browser collection slot", async () => {
  const { engine, store, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const target = context.sources[0]!;
  const streamedCard = card(target.id, "Streamed Browser Role");
  const holdCollection = deferred<void>();
  const browserReadStarted = deferred<void>();

  engine.collectSource.mockImplementation(async ({ lane, onCards }) => {
    if (lane === "http") {
      return {
        cards: [],
        pagesRead: 1,
        complete: false,
        requiresBrowser: true,
        notes: ["Needs browser"],
      };
    }
    await onCards?.([streamedCard]);
    // Keep holding the browser collection slot for this host until the streamed
    // browser detail read has proven it can start without waiting for collection to end.
    await holdCollection.promise;
    return {
      cards: [streamedCard],
      pagesRead: 1,
      complete: true,
      notes: [],
    };
  });

  engine.readListings.mockImplementation(({ cards, lane }) => {
    if (lane === "http") {
      return Promise.resolve({
        jobs: [],
        failures: cards.map((row) => ({
          url: row.url,
          reason: "Needs browser rendering",
          requiresBrowser: true,
        })),
      });
    }
    browserReadStarted.resolve();
    return Promise.resolve({
      jobs: cards.map((row) => ({
        ...found(row),
        facts: { fullListingRead: true },
      })),
      failures: [],
    });
  });

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    concurrency: { browser: 2 },
  });
  runners.push(runner);

  await runner.start({ depth: "quick", postedWithin: "any" });
  // Must resolve BEFORE holdCollection is released — proving detail reads are not blocked
  // behind the host's ongoing browser collection slot.
  await vi.waitFor(async () => {
    await browserReadStarted.promise;
  });
  expect(store.listJobs({ stage: "found" }).total).toBe(1);

  holdCollection.resolve();
  await finished(runner);
  expect(store.listJobs({ stage: "found" }).rows[0]?.fitScore).toBe(82);
});

test("selected Fit coalesces requests without sweeping unrelated ready jobs, even with a matching fingerprint", async () => {
  const { engine, store, context } = setup();
  const [a, b, c] = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3].map((n) => ({
      ...found({
        ...card("site-a", "Selected role " + n),
        url: "https://site-a.example/jobs/selected-" + n,
      }),
      sourceJobId: "selected-" + n,
    })),
  }).added as [number, number, number];
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);
  await runner.scoreUnscored(true);
  engine.fitJobs.mockClear();
  store.queueSelectedFits([c]);
  await runner.scoreUnscored(true, []);
  expect(engine.fitJobs).not.toHaveBeenCalled();
  const first = runner.scoreUnscored(true, store.queueSelectedFits([a]));
  const second = runner.scoreUnscored(true, store.queueSelectedFits([b]));
  await Promise.all([first, second]);
  expect(
    engine.fitJobs.mock.calls
      .flatMap(([batch]) => batch.jobs.map((job) => job.id))
      .sort(),
  ).toEqual([a, b].sort());
  expect(store.unscoredJobIds(10)).toEqual([c]);
  expect(store.getJobForFit(c)?.fitForceRescore).toBe(true);
});

test("selected Fit keeps its IDs across an Apply pause and an unanswered batch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { engine, store, context } = setup();
    const [a, b] = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2].map((n) => ({
        ...found({
          ...card("site-a", "Paused role " + n),
          url: "https://site-a.example/jobs/paused-" + n,
        }),
        sourceJobId: "paused-" + n,
      })),
    }).added as [number, number];
    let busy = true;
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      isApplyActive: () => busy,
    });
    runners.push(runner);
    engine.fitJobs.mockResolvedValueOnce([]);
    expect(await runner.scoreUnscored(true, store.queueSelectedFits([a]))).toBe(
      0,
    );
    expect(engine.fitJobs).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(
      engine.fitJobs.mock.calls.map(([batch]) =>
        batch.jobs.map((job) => job.id),
      ),
    ).toEqual([[a], [a]]);
    expect(store.unscoredJobIds(10)).toEqual([b]);
  } finally {
    vi.useRealTimers();
  }
});

test("explicit rescore_saved_jobs invokes fitJobs even when inputFingerprint matches and clears fitForceRescore", async () => {
  const { engine, store, context } = setup();
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [found(card("site-a", "Senior TypeScript Engineer"))],
  }).added as [number];

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  // Initial scoring persists inputFingerprint with score 82.
  await runner.scoreUnscored(true);
  expect(engine.fitJobs).toHaveBeenCalledTimes(1);
  expect(store.getJob(jobId)?.fitScore).toBe(82);
  expect(store.getJob(jobId)?.fit?.inputFingerprint).toBeTruthy();

  // Explicit user re-score marks fit_stale = 5 (fitForceRescore = true) and MUST call fitJobs again
  // even though profile, listing, and company history fingerprints are unchanged.
  engine.fitJobs.mockImplementationOnce(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 94,
        summary: "Fresh explicit judgment",
        short: "Fresh",
        reasons: ["Updated"],
        gaps: [],
      })),
    ),
  );
  const queued = store.queueSavedJobsRescore("found");
  expect(queued).toEqual({ queued: 1, alreadyQueued: 0 });
  expect(store.getJobForFit(jobId)?.fitForceRescore).toBe(true);

  await runner.scoreUnscored(true);
  expect(engine.fitJobs).toHaveBeenCalledTimes(2);
  expect(store.getJob(jobId)?.fitScore).toBe(94);
  expect(store.getJob(jobId)?.fitStale).toBe(false);
  expect(store.getJob(jobId)?.fitForceRescore).toBeUndefined();
});

test("explicit scoreUnscored(true) during active recovery picks up newly queued rescore rows before exiting", async () => {
  const { engine, store, context } = setup();
  const [firstId, secondId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...found({
          ...card("site-a", "First Recovery Role"),
          url: "https://site-a.example/jobs/recovery-1",
        }),
        sourceJobId: "recovery-1",
      },
      {
        ...found({
          ...card("site-a", "Second Cached Role"),
          url: "https://site-a.example/jobs/recovery-2",
        }),
        sourceJobId: "recovery-2",
      },
    ],
  }).added as [number, number];

  // Mark second job already scored & cached so initial recovery only snapshots firstId.
  store.setFit([
    {
      id: secondId,
      score: 70,
      summary: "Cached",
      short: "Cached",
      reasons: [],
      gaps: [],
    },
  ]);

  const firstGate = deferred<void>();
  const scoredIds: number[] = [];
  engine.fitJobs.mockImplementation(async ({ jobs }) => {
    if (jobs.some((j) => j.id === firstId)) await firstGate.promise;
    for (const j of jobs) scoredIds.push(j.id);
    return jobs.map((job) => ({
      id: job.id,
      score: 88,
      summary: "Scored",
      short: "Scored",
      reasons: [],
      gaps: [],
    }));
  });

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  const recoveryPromise = runner.scoreUnscored(false);
  await vi.waitFor(() => expect(engine.fitJobs).toHaveBeenCalledTimes(1));

  // While firstId is still in flight inside recovery, the person explicitly queues secondId.
  store.queueSavedJobsRescore("found");
  void runner.scoreUnscored(true);

  firstGate.resolve();
  await recoveryPromise;

  expect(scoredIds).toEqual(expect.arrayContaining([firstId, secondId]));
  expect(store.getJob(secondId)?.fitScore).toBe(88);
  expect(store.getJob(secondId)?.fitStale).toBe(false);
});

test("saved visible fit dispatch does not consume the fresh discovery lead batch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { engine, store, context } = setup();
    context.sources = context.sources.slice(0, 1);
    const target = context.sources[0]!;

    // Pre-existing saved job in the visible viewport.
    const [savedVisibleId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found({
            ...card(target.id, "Pre-existing Visible Role"),
            url: `https://${target.id}.example/jobs/saved-visible`,
          }),
          sourceJobId: "saved-visible",
        },
      ],
    }).added as [number];

    const holdCollection = deferred<void>();
    const freshA: ListingCard = {
      ...card(target.id, "Fresh Lead A"),
      url: `https://${target.id}.example/jobs/fresh-a`,
    };
    const freshB: ListingCard = {
      ...card(target.id, "Fresh Lead B"),
      url: `https://${target.id}.example/jobs/fresh-b`,
    };
    const dispatchedBatches: number[][] = [];
    let emitFresh!: (cards: ListingCard[]) => Promise<void>;

    engine.collectSource.mockImplementation(async ({ onCards }) => {
      emitFresh = (cards) => onCards?.(cards) ?? Promise.resolve();
      await holdCollection.promise;
      return {
        cards: [freshA, freshB],
        pagesRead: 1,
        complete: true,
        notes: [],
      };
    });
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((item) => ({
          ...found(item),
          sourceJobId: item.cardFingerprint,
        })),
        failures: [],
      }),
    );
    engine.fitJobs.mockImplementation(({ jobs }) => {
      dispatchedBatches.push(jobs.map((j) => j.id));
      return Promise.resolve(
        jobs.map((job) => ({
          id: job.id,
          score: 85,
          summary: "Good",
          short: "Good",
          reasons: [],
          gaps: [],
        })),
      );
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);
    runner.prioritizeFit([savedVisibleId]);

    await runner.start({ depth: "quick", postedWithin: "any" });
    await vi.waitFor(() =>
      expect(dispatchedBatches).toContainEqual([savedVisibleId]),
    );

    // Now 2 fresh jobs arrive (not in visibleIds): they must STILL flush immediately
    // as the fresh lead batch instead of waiting 3,000ms.
    await emitFresh([freshA, freshB]);
    await vi.advanceTimersByTimeAsync(500);

    expect(dispatchedBatches.length).toBe(2);
    expect(dispatchedBatches[1]).toHaveLength(2);

    holdCollection.resolve();
    await vi.advanceTimersByTimeAsync(500);
    await finished(runner);
  } finally {
    vi.useRealTimers();
  }
});

test("enforces a shared searchPages cap across browser collection and streamed browser detail reads together", async () => {
  const { engine, store, context } = setup();
  // Two browser sites with searchPages = 2: both sites hold collection slots,
  // and site 1 streams a card requiring readInBrowser. Total active browser
  // pages across collect + read must NEVER exceed 2 (the person's setting).
  const site1 = context.sources[0]!;
  const streamedCard: ListingCard = {
    ...card(site1.id, "Shared Cap Streamed Role"),
    url: `https://${site1.id}.example/jobs/shared-cap-1`,
  };
  let activeBrowserPages = 0;
  let peakBrowserPages = 0;
  const bothCollecting = deferred<void>();
  let collectingCount = 0;
  const releaseSite2 = deferred<void>();
  const readStarted = deferred<void>();

  engine.collectSource.mockImplementation(async ({ target, lane, onCards }) => {
    if (lane === "http") {
      return {
        cards: [],
        pagesRead: 1,
        complete: false,
        requiresBrowser: true,
        notes: ["Needs browser"],
      };
    }
    activeBrowserPages++;
    peakBrowserPages = Math.max(peakBrowserPages, activeBrowserPages);
    try {
      collectingCount++;
      if (collectingCount === 2) bothCollecting.resolve();
      if (target.id === site1.id) {
        await bothCollecting.promise;
        await onCards?.([streamedCard]);
        // Wait briefly while site2 still holds the 2nd slot: readInBrowser must
        // wait rather than pushing total active pages to 3.
        await new Promise((r) => setTimeout(r, 150));
        releaseSite2.resolve();
        await readStarted.promise;
        return {
          cards: [streamedCard],
          pagesRead: 1,
          complete: true,
          notes: [],
        };
      }
      await releaseSite2.promise;
      return { cards: [], pagesRead: 1, complete: true, notes: [] };
    } finally {
      activeBrowserPages--;
    }
  });
  engine.readListings.mockImplementation(({ cards, lane }) => {
    if (lane === "http") {
      return Promise.resolve({
        jobs: [],
        failures: cards.map((c) => ({
          url: c.url,
          reason: "Needs browser",
          requiresBrowser: true,
        })),
      });
    }
    activeBrowserPages++;
    peakBrowserPages = Math.max(peakBrowserPages, activeBrowserPages);
    readStarted.resolve();
    try {
      return Promise.resolve({
        jobs: cards.map((c) => ({
          ...found(c),
          sourceJobId: c.cardFingerprint,
        })),
        failures: [],
      });
    } finally {
      activeBrowserPages--;
    }
  });

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    browserPages: () => 2,
  });
  runners.push(runner);

  await runner.start({ depth: "quick", postedWithin: "any" });
  await finished(runner);
  expect(peakBrowserPages).toBeLessThanOrEqual(2);
  expect(store.findKnownUrls([streamedCard.url])).toEqual([streamedCard.url]);
});

test("keeps bulk fit_stale=5 rows out of active Quick Search fits and drains them in post-search recovery", async () => {
  const { engine, store, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const target = context.sources[0]!;

  // Seed two cached saved jobs and mark them for explicit bulk re-score (fit_stale=5).
  const [bulkA, bulkB] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...found({
          ...card(target.id, "Bulk Cached Role A"),
          url: `https://${target.id}.example/jobs/bulk-a`,
        }),
        sourceJobId: "bulk-a",
      },
      {
        ...found({
          ...card(target.id, "Bulk Cached Role B"),
          url: `https://${target.id}.example/jobs/bulk-b`,
        }),
        sourceJobId: "bulk-b",
      },
    ],
  }).added as [number, number];
  store.setFit([
    {
      id: bulkA,
      score: 70,
      summary: "Old A",
      short: "Old A",
      reasons: [],
      gaps: [],
    },
    {
      id: bulkB,
      score: 65,
      summary: "Old B",
      short: "Old B",
      reasons: [],
      gaps: [],
    },
  ]);
  store.queueSavedJobsRescore("found");
  expect(store.backgroundFitJobIds(10)).toEqual(
    expect.arrayContaining([bulkA, bulkB]),
  );

  const freshCard: ListingCard = {
    ...card(target.id, "Fresh Quick Search Role"),
    url: `https://${target.id}.example/jobs/fresh-qs`,
  };
  const holdCollect = deferred<void>();
  const scoredDuringSearch: number[] = [];
  let searchFinished = false;

  engine.collectSource.mockImplementation(async () => {
    await holdCollect.promise;
    return {
      cards: [freshCard],
      pagesRead: 1,
      complete: true,
      notes: [],
    };
  });
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((c) => ({ ...found(c), sourceJobId: c.cardFingerprint })),
      failures: [],
    }),
  );
  engine.fitJobs.mockImplementation(({ jobs }) => {
    if (!searchFinished) {
      for (const j of jobs) scoredDuringSearch.push(j.id);
    }
    return Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 89,
        summary: "Fresh score",
        short: "Fresh",
        reasons: [],
        gaps: [],
      })),
    );
  });

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  await runner.start({ depth: "quick", postedWithin: "any" });
  // Trigger explicit scoreUnscored(true) while Quick Search is active (simulating
  // confirming Re-score during an active search).
  void runner.scoreUnscored(true);
  holdCollect.resolve();
  await finished(runner);
  searchFinished = true;

  // Bulk fit_stale=5 rows must NOT have been scored inside active Quick Search fits.
  expect(scoredDuringSearch).not.toContain(bulkA);
  expect(scoredDuringSearch).not.toContain(bulkB);
  expect(store.getJobForFit(bulkA)?.fitForceRescore).toBe(true);
  expect(store.getJobForFit(bulkB)?.fitForceRescore).toBe(true);

  // Post-search recovery drains the fit_stale=5 rows cleanly.
  await runner.scoreUnscored(true);
  expect(store.getJob(bulkA)?.fitScore).toBe(89);
  expect(store.getJob(bulkB)?.fitScore).toBe(89);
  expect(store.getJob(bulkA)?.fitStale).toBe(false);
  expect(store.getJob(bulkB)?.fitStale).toBe(false);
});

test("in-flight automatic fit response never consumes an explicit queueSavedJobsRescore", async () => {
  const { engine, store, context } = setup();
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...found({
          ...card("site-a", "In-Flight Force Rescore Role"),
          url: "https://site-a.example/jobs/in-flight-force",
        }),
        sourceJobId: "in-flight-force",
      },
    ],
  }).added as [number];
  // Seed an initial cached score, then mark stale=1 (automatic pending score).
  store.setFit([
    {
      id: jobId,
      score: 60,
      summary: "Initial",
      short: "Initial",
      reasons: [],
      gaps: [],
    },
  ]);
  store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(jobId);

  const firstGate = deferred<void>();
  let callCount = 0;
  engine.fitJobs.mockImplementation(async ({ jobs }) => {
    callCount++;
    const currentCall = callCount;
    if (currentCall === 1) await firstGate.promise;
    return jobs.map((job) => ({
      id: job.id,
      score: currentCall === 1 ? 65 : 92,
      summary: currentCall === 1 ? "Stale auto" : "Fresh explicit",
      short: currentCall === 1 ? "Stale" : "Fresh",
      reasons: [],
      gaps: [],
    }));
  });

  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  const recovery = runner.scoreUnscored(false);
  await vi.waitFor(() => expect(callCount).toBe(1));

  // While the automatic score is still in flight, the person explicitly confirms Re-score saved jobs.
  store.queueSavedJobsRescore("found");
  expect(store.getJobForFit(jobId)?.fitForceRescore).toBe(true);
  void runner.scoreUnscored(true);

  firstGate.resolve();
  await recovery;

  expect(callCount).toBe(2);
  expect(store.getJob(jobId)?.fitScore).toBe(92);
  expect(store.getJob(jobId)?.fitSummary).toBe("Fresh explicit");
  expect(store.getJob(jobId)?.fitStale).toBe(false);
});

test("viewport deferred fit enqueue does not consume the fresh discovery lead batch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { engine, store, context } = setup();
    context.sources = context.sources.slice(0, 1);
    const target = context.sources[0]!;

    // Seed a view-deferred (fit_stale=4) saved job that prioritizeFit will wake via requestDeferredFits -> enqueue({ fresh: false }).
    const [deferredSavedId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found({
            ...card(target.id, "Deferred Viewport Role"),
            url: `https://${target.id}.example/jobs/deferred-viewport`,
          }),
          sourceJobId: "deferred-viewport",
        },
      ],
    }).added as [number];
    store.setFit([
      {
        id: deferredSavedId,
        score: 72,
        summary: "Old score",
        short: "Old",
        reasons: [],
        gaps: [],
      },
    ]);
    store
      .sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?")
      .run(deferredSavedId);

    const holdCollection = deferred<void>();
    const freshA: ListingCard = {
      ...card(target.id, "Fresh Discovery Lead 1"),
      url: `https://${target.id}.example/jobs/fresh-lead-1`,
    };
    const freshB: ListingCard = {
      ...card(target.id, "Fresh Discovery Lead 2"),
      url: `https://${target.id}.example/jobs/fresh-lead-2`,
    };
    const dispatchedBatches: number[][] = [];
    let emitFresh!: (cards: ListingCard[]) => Promise<void>;

    engine.collectSource.mockImplementation(async ({ onCards }) => {
      emitFresh = (cards) => onCards?.(cards) ?? Promise.resolve();
      await holdCollection.promise;
      return {
        cards: [freshA, freshB],
        pagesRead: 1,
        complete: true,
        notes: [],
      };
    });
    engine.readListings.mockImplementation(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((item) => ({
          ...found(item),
          sourceJobId: item.cardFingerprint,
        })),
        failures: [],
      }),
    );
    engine.fitJobs.mockImplementation(({ jobs }) => {
      dispatchedBatches.push(jobs.map((j) => j.id));
      return Promise.resolve(
        jobs.map((job) => ({
          id: job.id,
          score: 86,
          summary: "Scored",
          short: "Scored",
          reasons: [],
          gaps: [],
        })),
      );
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);

    await runner.start({ depth: "quick", postedWithin: "any" });
    // Scroll brings deferredSavedId into view -> prioritizeFit calls enqueue(requested, { fresh: false }).
    runner.prioritizeFit([deferredSavedId]);
    await vi.waitFor(() =>
      expect(dispatchedBatches).toContainEqual([deferredSavedId]),
    );
    // Scroll away before fresh discovery jobs arrive.
    runner.prioritizeFit([]);

    await emitFresh([freshA, freshB]);
    await vi.advanceTimersByTimeAsync(500);

    expect(dispatchedBatches.length).toBe(2);
    expect(dispatchedBatches[1]).toHaveLength(2);

    holdCollection.resolve();
    await vi.advanceTimersByTimeAsync(500);
    await finished(runner);
  } finally {
    vi.useRealTimers();
  }
});

test("runner records collector outsideWindowCount, passes seenUrls, and preserves restored cards on stoppedAtBoundary", async () => {
  const { runner, context, engine, store } = setup();
  context.sources = context.sources.slice(0, 1);
  const target = context.sources[0]!;
  const recentDate = new Date(Date.now() - 86_400_000).toISOString();
  const freshCard = {
    ...card(target.id, "Fresh Backend Engineer"),
    postedAt: recentDate,
  };
  const seenCard = card(target.id, "Previously Screened Engineer");
  store.rememberSeenCards([
    {
      url: seenCard.url,
      cardFingerprint: seenCard.cardFingerprint,
      roleGoalsKey: "test-key",
      verdict: "unrelated",
    },
  ]);

  let seenLookupResult: readonly string[] | undefined;
  engine.collectSource.mockImplementation((input) => {
    seenLookupResult = input.seenUrls?.(
      [{ url: seenCard.url, cardFingerprint: seenCard.cardFingerprint }],
      "test-key",
    );
    return Promise.resolve({
      cards: [freshCard],
      pagesRead: 3,
      complete: true,
      outsideWindowCount: 14,
      stoppedAtBoundary: true,
      notes: [
        "1 listings collected; 3 page addresses attempted; all in-window pages covered.",
      ],
    });
  });
  engine.screenCards.mockImplementation(({ cards, onRelated }) =>
    Promise.resolve().then(async () => {
      await onRelated?.([...cards]);
      return { related: [...cards], seen: [], skipped: 0 };
    }),
  );
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((item) => ({ ...found(item), postedAt: recentDate })),
      failures: [],
    }),
  );

  const started = await runner.start({ depth: "quick", postedWithin: "week" });
  const done = await finished(runner);
  const row = createSearchSourcesStore(store).get(started.id, target.id);

  expect(done.search?.state).toBe("done");
  expect(seenLookupResult).toEqual([seenCard.url]);
  expect(row).toMatchObject({
    state: "done",
    found: 1,
    added: 1,
  });
  expect(row?.message).toContain("14 older than your 7-day filter");
});

test("suspend unsubscribes store and aiAccess listeners so subsequent events never restart fit_batch", async () => {
  const { store, engine, context } = setup();
  let onChangeListener: (() => void) | null = null;
  let onRecheckListener: (() => void) | null = null;
  const aiAccess = {
    onRefused: vi.fn(() => () => undefined),
    onChange: vi.fn((listener: () => void) => {
      onChangeListener = listener;
      return () => {
        onChangeListener = null;
      };
    }),
    onRecheck: vi.fn((listener: () => void) => {
      onRecheckListener = listener;
      return () => {
        onRecheckListener = null;
      };
    }),
    status: vi.fn(() => ({ state: "ready" as const })),
    reportRefusal: vi.fn(),
  };

  const runner = createJobSearchRunner({
    store,
    engine,
    aiAccess: aiAccess as unknown as NonNullable<
      Parameters<typeof createJobSearchRunner>[0]["aiAccess"]
    >,
    readContext: () => Promise.resolve(context),
  });
  runners.push(runner);

  store.saveFoundJobs({
    searchId: null,
    jobs: [found(card("greenhouse"))],
  });
  runner.suspend();

  expect(onChangeListener).toBeNull();
  expect(onRecheckListener).toBeNull();

  // Subsequent store notifications must never kick off fitJobs on the suspended runner.
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: [1],
    searchId: null,
  });
  store.notify({
    cause: "profile",
    stages: [],
    ids: null,
    searchId: null,
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  expect(engine.fitJobs).not.toHaveBeenCalled();
});

test("an undated card with a saved detail date counts as already seen on a repeat search", async () => {
  const { runner, engine, store, context } = setup();
  context.sources = context.sources.slice(0, 1);
  const listing = card("one");
  engine.collectSource.mockResolvedValue({
    cards: [listing], pagesRead: 1, complete: true, notes: [],
  });
  engine.readListings.mockImplementation(({ cards }) =>
    Promise.resolve({
      jobs: cards.map((entry) => ({
        ...found(entry), postedAt: new Date(Date.now() - 60 * 86_400_000).toISOString(),
      })),
      failures: [],
    }),
  );
  await runner.start({ postedWithin: "month" });
  await finished(runner);
  const first = store.listJobs({ stage: "found" }).rows[0]!;
  expect(store.getJob(first.id)?.postedAt).toBeTruthy();
  engine.readListings.mockClear();
  const repeat = await runner.start({ postedWithin: "month" });
  await finished(runner);
  const row = createSearchSourcesStore(store).get(repeat.id, "one");
  expect(row?.message).toContain("1 already seen");
  expect(row?.message).not.toContain("older than");
  expect(runner.status().search?.alreadySaved).toBe(1);
  expect(engine.readListings.mock.calls.flatMap(([input]) => input.cards)).toEqual([]);
});

test("raising browserPages mid-search starts queued browser sites immediately without pausing fit on non-fit settings changes", async () => {
  const { store, engine, context } = setup(() => true);
  const sources = [
    context.sources[0]!,
    context.sources[1]!,
    {
      ...context.sources[0]!,
      id: "site-three",
      label: "Site Three",
      startingUrl: "https://site-three.example/jobs",
    },
  ];
  const gates = new Map(sources.map((source) => [source.id, deferred<void>()]));
  const startedBrowser: string[] = [];
  engine.collectSource.mockImplementation(async ({ target, lane }) => {
    if (lane === "http") {
      return {
        cards: [],
        pagesRead: 1,
        complete: false,
        requiresBrowser: true,
        notes: ["Needs browser"],
      };
    }
    startedBrowser.push(target.id);
    await gates.get(target.id)!.promise;
    return { cards: [], pagesRead: 1, complete: true, notes: [] };
  });
  const wakeBrowserQueue = vi.fn();
  const engineWithWake = { ...engine, wakeBrowserQueue };

  let browserPages = 1;
  let readContextCalls = 0;
  const runner = createJobSearchRunner({
    store,
    engine: engineWithWake,
    readRemoteCountsAsAnyLocation: () => true,
    browserPages: () => browserPages,
    readContext: () => {
      readContextCalls += 1;
      return Promise.resolve({
        ...context,
        sources,
        remoteCountsAsAnyLocation: true,
      });
    },
  });
  runners.push(runner);

  await runner.start({ depth: "quick", postedWithin: "any" });
  await vi.waitFor(() => expect(startedBrowser).toHaveLength(1));
  const readsBeforeSettings = readContextCalls;

  // Raising searchPages mid-search and emitting a settings notification
  // immediately wakes the remaining queued browser sites without scheduling a
  // profile/fit rescan when remoteCountsAsAnyLocation is unchanged.
  browserPages = 3;
  store.notify({
    cause: "settings",
    stages: [],
    ids: [],
    searchId: null,
  });

  await vi.waitFor(() => expect(startedBrowser).toHaveLength(3));
  expect(wakeBrowserQueue).toHaveBeenCalledTimes(1);
  expect(readContextCalls).toBe(readsBeforeSettings);

  for (const gate of gates.values()) gate.resolve();
  await finished(runner);
});

test("partial collection and partial detail reads record failed site health instead of healthy while preserving blocked", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  sites.add({ text: "https://incomplete-collection.example/jobs" });
  sites.add({ text: "https://partial-details.example/jobs" });
  sites.add({ text: "https://blocked-partial.example/jobs" });
  // Seed all three as previously healthy so we verify partial runs demote them.
  for (const id of [1, 2, 3]) {
    sites.record(id, { health: "healthy", lane: "http", signInState: "not_required" });
  }
  context.sources = sites.enabled().map(jobSiteTarget);

  engine.collectSource.mockImplementation(async ({ target, onCards }) => {
    const id = Number(target.id);
    if (id === 1) {
      await onCards?.(numberedCards(target.id, 2, "Backend Engineer"));
      return {
        cards: [],
        complete: false,
        pagesRead: 1,
        notes: ["Pagination stopped mid-way."],
      };
    }
    if (id === 2) {
      await onCards?.(numberedCards(target.id, 2, "Backend Engineer"));
      return { cards: [], complete: true, pagesRead: 1, notes: [] };
    }
    await onCards?.(numberedCards(target.id, 1, "Backend Engineer"));
    return {
      cards: [],
      complete: false,
      blockedBy: "security_check",
      pagesRead: 1,
      notes: ["Bot challenge interrupted collection."],
    };
  });

  engine.readListings.mockImplementation(({ cards }) => {
    if (cards[0]?.sourceId === "2") {
      return Promise.resolve({
        jobs: [found(cards[0])],
        failures: cards.slice(1).map((c) => ({
          url: c.url,
          reason: "HTTP 502 while reading detail page.",
        })),
      });
    }
    return Promise.resolve({ jobs: cards.map(found), failures: [] });
  });

  await runner.start({ postedWithin: "any" });
  await finished(runner);

  expect(sites.get(1)?.health).toBe("failed");
  expect(sites.get(2)?.health).toBe("failed");
  expect(sites.get(3)?.health).toBe("blocked");
  const rows = createSearchSourcesStore(store).list({}).rows;
  expect(rows.find((r) => r.sourceId === "1")?.state).toBe("partial");
  expect(rows.find((r) => r.sourceId === "2")?.state).toBe("partial");
  expect(rows.find((r) => r.sourceId === "3")?.state).toBe("partial");
});

test("unconfirmed zero-result sites do not record healthy or resolve sign-in, while confirmed-empty and outside-window sites stay healthy", async () => {
  const { runner, engine, store, context } = setup();
  const sites = createJobSitesStore(store);
  const access = createSourceAccessStore(store);
  sites.add({ text: "https://zero-unconfirmed.example/jobs" });
  sites.add({ text: "https://zero-empty-confirmed.example/jobs" });
  sites.add({ text: "https://zero-outside-window.example/jobs" });
  sites.add({ text: "https://zero-signin-pending.example/jobs" });
  for (const id of [1, 2, 3]) {
    sites.record(id, { health: "healthy", lane: "http", signInState: "not_required" });
  }
  sites.record(4, { health: "needs_sign_in", lane: "browser", signInState: "required" });
  access.request(4, "Sign in required");
  context.sources = sites.enabled().map(jobSiteTarget);

  engine.collectSource.mockImplementation(({ target }) => {
    const id = Number(target.id);
    if (id === 1) {
      return Promise.resolve({
        cards: [],
        complete: true,
        pagesRead: 1,
        notes: ["Finished with no cards and no empty confirmation."],
      });
    }
    if (id === 2) {
      return Promise.resolve({
        cards: [],
        complete: true,
        emptyConfirmed: true,
        pagesRead: 1,
        notes: ["The site explicitly reports no open positions."],
      });
    }
    if (id === 3) {
      return Promise.resolve({
        cards: [],
        complete: true,
        outsideWindowCount: 4,
        pagesRead: 1,
        notes: ["All listings were older than the active date filter."],
      });
    }
    return Promise.resolve({
      cards: [],
      complete: true,
      pagesRead: 1,
      notes: ["Unconfirmed empty read while sign-in ticket is open."],
    });
  });

  await runner.start({ postedWithin: "any" });
  await finished(runner);

  expect(sites.get(1)?.health).toBe("failed");
  expect(sites.get(2)?.health).toBe("healthy");
  expect(sites.get(3)?.health).toBe("healthy");
  expect(sites.get(4)?.health).toBe("needs_sign_in");
  expect(access.pending(4)).toBe(true);
});
