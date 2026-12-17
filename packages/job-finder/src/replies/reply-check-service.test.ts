import {
  AiProviderNotConfiguredError,
  createDeterministicJobFinderAiClient,
  getModelUsageContext,
} from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplyRawPageHands, FoundJob, ReplyCheckOutcome } from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createJobFinderRepository,
  createReplyScheduleStore,
  createTrackerStore,
  boardCheckTargets,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTrackerCommandRunner } from "../tracker-commands";
import { createReplyCheckScheduler } from "../reply-check-scheduler";
import {
  BOARD_CHECK_INTERVAL_MS,
  BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS,
  checkApplicationBoards,
  type BoardCheckServiceDeps,
} from "./board-check-service";
import { createReplyCheckService } from "./reply-check-service";

const stores: JobStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeJob(n: number, company = `Employer ${n}`): FoundJob {
  return {
    title: `Role ${n}`,
    company,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Role ${n} description`,
  };
}

function createFixture(sentCount = 2, filePath = ":memory:") {
  const store = openJobStore(filePath);
  stores.push(store);
  const repository = createJobFinderRepository(store);
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [makeJob(1, "Acme Corp"), makeJob(2, "Beacon Labs")],
  });
  approveOriginalResumesForTests(store, added);
  createApplicationStore(store).applyJobs({ selection: { ids: added } });
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  for (let i = 0; i < sentCount; i += 1) {
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ? WHERE job_id = ?",
      )
      .run(now - 86_400_000, now - 86_400_000, added[i]!);
  }
  return {
    store,
    repository,
    tracker: createTrackerStore(store),
    ids: added,
    now,
  };
}

function fakeMechanics(url: string): ApplyRawPageHands {
  return {
    readPage: vi.fn(() =>
      Promise.resolve({
        url,
        title: "Inbox",
        headings: [{ level: 1, text: "Inbox" }],
        controls: [],
        actions: [],
        links: [],
        clickables: [],
        openedTabs: [],
        validationErrors: [],
        stepLabel: null,
        loading: false,
        bodyText: "Inbox ready",
      }),
    ),
    readText: vi.fn(() => Promise.resolve("Inbox ready")),
    navigate: vi.fn(() => Promise.resolve({ ok: true as const, url })),
    followLink: vi.fn(() => Promise.resolve({ ok: true as const, url })),
    clickAction: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    clickElement: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    fillText: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    chooseOption: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    setToggle: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    uploadFile: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    scroll: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    wait: vi.fn(() => Promise.resolve(undefined)),
    goBack: vi.fn(() => Promise.resolve({ ok: true as const, url })),
    pressKey: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    closeAuxiliaryTabs: vi.fn(() => Promise.resolve(undefined)),
  };
}

describe("signed-in board history", () => {
  it("routes a rejection to one job, reports the board, and keeps Undo through a recheck", async () => {
    const { store, repository, tracker, ids, now } = createFixture();
    const [first, second] = ids as [number, number];
    const url = "https://board.example.test/jobs";
    store.sql("INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Board',?,1,'browser','not_required')").run(url);
    expect(boardCheckTargets(store)).toEqual([]);
    // Search does not require login, but an actual on-board submission does.
    store.sql(`INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest,review_json)
      SELECT id,attempt,'{}','test',? FROM applications WHERE job_id=?
      ON CONFLICT(application_id) DO UPDATE SET review_json=excluded.review_json`)
      .run(JSON.stringify({pageUrl: url + "/2"}), second);
    expect(boardCheckTargets(store)[0]?.listings.size).toBe(2);
    // A renamed source follows its stable id. A deleted source's label
    // must not associate its applications with another saved account.
    store.sql("UPDATE job_sightings SET source_id=(SELECT id FROM job_sites WHERE label='Board')").run();
    store.sql("UPDATE job_sites SET label='Renamed board' WHERE label='Board'").run();
    store.sql("INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Board','https://different.example.test',1,'browser','signed_in')").run();
    expect(boardCheckTargets(store).map((target) => target.url)).toEqual([url]);
    store.sql("UPDATE job_sites SET lane='http' WHERE label='Renamed board'").run();
    expect(boardCheckTargets(store)).toEqual([]);
    store.sql("UPDATE job_sites SET site_profile_json=? WHERE label='Renamed board'")
      .run(JSON.stringify({report: {account: "created"}}));
    expect(boardCheckTargets(store).map((target) => target.url)).toEqual([url]);
    const boards = createReplyScheduleStore(store, "board");
    boards.setEnabled(true, now);
    let signedIn = true;
    const check = () => checkApplicationBoards({
      store, repository, now: () => now,
      browser: {
        withTaskPage: async (options, run) => {
          expect(options).toMatchObject({url, privatePage: true});
          const outcome = await run(fakeMechanics(url), options.signal);
          return {value: outcome.value, tabId: null};
        },
      },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true, model: "test-model", modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn(() => Promise.resolve({
          content: "", toolCalls: [{
            id: "result", type: "function" as const,
            function: { name: "finish_board_check", arguments: JSON.stringify({
              boardStatus: signedIn ? "available" : "signed_out",
              historyUrl: signedIn ? url : null, matchedJobIds: signedIn ? [first,second] : [],
              ambiguousCount: 0,
              findings: signedIn ? [{
                jobId: second, outcome: "rejected", title: "Not accepted",
                summary: null, date: null,
              }] : [],
            }) },
          }],
        })),
      },
    }, new AbortController().signal);
    expect(await check()).toBe(true);
    expect(boards.read().boardSummary).toContain("2 matched, 1 change");
    expect(tracker.getRow(first)?.status).toBe("applied");
    expect(tracker.getRow(second)).toMatchObject({status: "rejected", statusSource: "board"});
    expect(tracker.replyChanges()).toMatchObject([{source: "board", jobId: second, automatic: true}]);
    const undoId = tracker.replyChanges()[0]!.undoId;
    expect(boards.read().boardChanges).toEqual({ count: 1, through: undoId });
    boards.reviewBoardChanges(undoId);
    expect(boards.read().boardChanges?.count).toBe(0);
    tracker.undoChange(undoId, second);
    expect(await check()).toBe(true);
    expect(boards.read().boardSummary).toContain("2 matched, 0 changes");
    expect(tracker.getRow(second)?.status).toBe("applied");
    expect(tracker.replyChanges()).toEqual([]);
    signedIn = false;
    expect(await check()).toBe(false);
    expect(boards.read().boardSummary).toContain("signed out");
    expect(createReplyScheduleStore(store).read().enabled).toBe(false);
    store.sql("UPDATE job_sites SET enabled=0").run();
    expect(boardCheckTargets(store)).toEqual([]);
  });

  it("deduplicates concurrent sweeps, resumes from durable per-board state after abort, and advances next_check_at", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const repository = createJobFinderRepository(store);
    let clock = Date.UTC(2026, 11, 14, 12, 0, 0);

    const sites = [
      { label: "Alpha", url: "https://alpha.example.test/jobs", history: "https://alpha.example.test/applications" },
      { label: "Beta", url: "https://beta.example.test/jobs", history: "https://beta.example.test/applications" },
      { label: "Gamma", url: "https://gamma.example.test/jobs", history: "https://gamma.example.test/applications" },
    ];
    const jobs: FoundJob[] = sites.map((site, index) => ({
      ...makeJob(index + 1, `Company ${site.label}`),
      url: `${site.url}/${index + 1}`,
      sourceId: site.label.toLowerCase(),
      sourceLabel: site.label,
    }));
    const { added } = store.saveFoundJobs({ searchId: null, jobs });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    for (let i = 0; i < sites.length; i += 1) {
      store
        .sql(
          "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES(?,?,1,'browser','signed_in')",
        )
        .run(sites[i]!.label, sites[i]!.url);
      store
        .sql(
          "UPDATE applications SET state='submitted', submitted_at=?, updated_at=? WHERE job_id=?",
        )
        .run(clock - 86_400_000, clock - 86_400_000, added[i]!);
    }

    const boards = createReplyScheduleStore(store, "board");
    boards.setEnabled(true, clock);

    const openedUrls: string[] = [];
    const seenFacts: Array<Record<string, unknown>> = [];
    const abortOnGamma = new AbortController();
    let shouldAbortGamma = true;
    let releaseFirstBoard!: () => void;
    let pauseFirstBoard = false;

    const makeDeps = (): BoardCheckServiceDeps => ({
      store,
      repository,
      now: () => clock,
      browser: {
        withTaskPage: async (options, run) => {
          openedUrls.push(options.url);
          if (pauseFirstBoard && openedUrls.length === 1) {
            await new Promise<void>((resolve) => {
              releaseFirstBoard = resolve;
            });
          }
          if (shouldAbortGamma && options.url.includes("gamma.example.test")) {
            abortOnGamma.abort(new Error("paused mid-sweep"));
            options.signal.throwIfAborted();
          }
          const outcome = await run(fakeMechanics(options.url), options.signal);
          return { value: outcome.value, tabId: null };
        },
      },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn<
          NonNullable<BoardCheckServiceDeps["aiClient"]["chatWithTools"]>
        >((messages) => {
          const factsMsg = messages.find(
            (message) =>
              message.role === "user" &&
              typeof message.content === "string" &&
              message.content.includes("trackedApplications"),
          );
          const parsed =
            factsMsg && typeof factsMsg.content === "string"
              ? (JSON.parse(factsMsg.content) as Record<string, unknown>)
              : {};
          seenFacts.push(parsed);
          const boardUrl = typeof parsed.boardUrl === "string" ? parsed.boardUrl : "";
          const matchedSite = sites.find((site) => site.url === boardUrl);
          const apps = Array.isArray(parsed.trackedApplications)
            ? (parsed.trackedApplications as Array<{ jobId: number }>)
            : [];
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "finish",
                type: "function" as const,
                function: {
                  name: "finish_board_check",
                  arguments: JSON.stringify({
                    boardStatus: "available",
                    historyUrl: matchedSite ? boardUrl : null,
                    matchedJobIds: apps.map((app) => app.jobId),
                    ambiguousCount: 0,
                    findings: [],
                  }),
                },
              },
            ],
          });
        }),
      },
    });

    // Sweep 1 aborts on Gamma after Alpha and Beta finish durably.
    await expect(
      checkApplicationBoards(makeDeps(), abortOnGamma.signal, {
        trigger: "scheduled",
      }),
    ).rejects.toThrow("paused mid-sweep");
    expect(openedUrls).toEqual([
      "https://alpha.example.test/jobs",
      "https://beta.example.test/jobs",
      "https://gamma.example.test/jobs",
    ]);
    expect(boards.getBoard("alpha.example.test")?.nextCheckAt).toBe(
      clock + BOARD_CHECK_INTERVAL_MS,
    );
    expect(boards.getBoard("beta.example.test")?.nextCheckAt).toBe(
      clock + BOARD_CHECK_INTERVAL_MS,
    );
    // Clean abort removes Gamma's temporary checking row without marking it failed.
    expect(boards.getBoard("gamma.example.test")).toBeNull();
    // Overall schedule stays due until Gamma finishes.
    expect(boards.read().nextCheckAt).toBe(clock);

    // Resuming 5 minutes later skips Alpha and Beta and checks ONLY Gamma.
    shouldAbortGamma = false;
    openedUrls.length = 0;
    clock += 5 * 60 * 1_000;
    expect(
      await checkApplicationBoards(makeDeps(), new AbortController().signal, {
        trigger: "scheduled",
      }),
    ).toBe(true);
    expect(openedUrls).toEqual(["https://gamma.example.test/jobs"]);
    // Combined summary preserves Alpha & Beta alongside Gamma, and next_check_at advances.
    expect(boards.read().boardSummary).toContain("alpha.example.test · 1 matched, 0 changes");
    expect(boards.read().boardSummary).toContain("beta.example.test · 1 matched, 0 changes");
    expect(boards.read().boardSummary).toContain("gamma.example.test · 1 matched, 0 changes");
    expect(boards.read().nextCheckAt).toBe(
      clock - 5 * 60 * 1_000 + BOARD_CHECK_INTERVAL_MS,
    );

    // Another scheduled call right after does zero browser work.
    openedUrls.length = 0;
    expect(
      await checkApplicationBoards(makeDeps(), new AbortController().signal, {
        trigger: "scheduled",
      }),
    ).toBe(true);
    expect(openedUrls).toEqual([]);

    // Concurrent calls on the same JobStore share one in-flight sweep.
    clock += BOARD_CHECK_INTERVAL_MS;
    pauseFirstBoard = true;
    const firstCall = checkApplicationBoards(
      makeDeps(),
      new AbortController().signal,
      { trigger: "scheduled" },
    );
    const secondCall = checkApplicationBoards(
      makeDeps(),
      new AbortController().signal,
      { trigger: "scheduled" },
    );
    await vi.waitFor(() => expect(openedUrls).toHaveLength(1));
    releaseFirstBoard();
    const [r1, r2] = await Promise.all([firstCall, secondCall]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(openedUrls).toHaveLength(3);
    // Informative facts on the second sweep include previousCheck and siteSignInState.
    expect(seenFacts.at(-1)).toMatchObject({
      siteSignInState: "signed_in",
      previousCheck: { status: "available" },
    });
  });

  it("backs off signed-out boards for 24h while reusing saved historyUrl and wakes immediately on fresh sign-in", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const repository = createJobFinderRepository(store);
    let clock = Date.UTC(2026, 11, 14, 12, 0, 0);

    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...makeJob(1, "SignedInCo"),
          url: "https://good.example.test/jobs/1",
          sourceId: "good",
          sourceLabel: "Good",
        },
        {
          ...makeJob(2, "SignedOutCo"),
          url: "https://out.example.test/jobs/2",
          sourceId: "out",
          sourceLabel: "Out",
        },
        {
          ...makeJob(3, "RequiredOnlyCo"),
          url: "https://req.example.test/jobs/3",
          sourceId: "req",
          sourceLabel: "Req",
        },
      ],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    for (const id of added) {
      store
        .sql(
          "UPDATE applications SET state='submitted', submitted_at=?, updated_at=? WHERE job_id=?",
        )
        .run(clock - 86_400_000, clock - 86_400_000, id);
    }
    store
      .sql(
        "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Good','https://good.example.test/jobs',1,'browser','signed_in')",
      )
      .run();
    store
      .sql(
        "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Out','https://out.example.test/jobs',1,'browser','signed_in')",
      )
      .run();
    // Stale site_profile_json must not treat a sign_in_state='required' board without native applies as signed in.
    store
      .sql(
        "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state,site_profile_json) VALUES('Req','https://req.example.test/jobs',1,'browser','required',?)",
      )
      .run(JSON.stringify({ report: { account: "signed_in" } }));
    expect(boardCheckTargets(store).map((target) => target.host)).toEqual([
      "good.example.test",
      "out.example.test",
    ]);

    const boards = createReplyScheduleStore(store, "board");
    boards.setEnabled(true, clock);

    let outSignedIn = false;
    const openedUrls: string[] = [];
    const runScheduled = () =>
      checkApplicationBoards(
        {
          store,
          repository,
          now: () => clock,
          browser: {
            withTaskPage: async (options, run) => {
              openedUrls.push(options.url);
              const mechanics = fakeMechanics(options.url);
              // Allow navigating to a clean history URL on good.example.test.
              if (options.url === "https://good.example.test/jobs") {
                mechanics.readPage = vi.fn(() =>
                  Promise.resolve({
                    url: "https://good.example.test/my/applications",
                    title: "Applications",
                    headings: [{ level: 1, text: "Applications" }],
                    controls: [],
                    actions: [],
                    links: [],
                    clickables: [],
                    openedTabs: [],
                    validationErrors: [],
                    stepLabel: null,
                    loading: false,
                    bodyText: "Applications",
                  }),
                );
              }
              const outcome = await run(mechanics, options.signal);
              return { value: outcome.value, tabId: null };
            },
          },
          aiClient: {
            getStatus: () => ({
              ...createDeterministicJobFinderAiClient().getStatus(),
              ready: true,
              model: "test-model",
              modelContextWindowTokens: 128_000,
            }),
            chatWithTools: vi.fn<
              NonNullable<BoardCheckServiceDeps["aiClient"]["chatWithTools"]>
            >((messages) => {
              const factsMsg = messages.find(
                (message) =>
                  message.role === "user" &&
                  typeof message.content === "string" &&
                  message.content.includes("trackedApplications"),
              );
              const facts = JSON.parse(
                typeof factsMsg?.content === "string" ? factsMsg.content : "{}",
              ) as { boardUrl: string };
              const isOut = facts.boardUrl.includes("out.example.test");
              const available = !isOut || outSignedIn;
              return Promise.resolve({
                content: "",
                toolCalls: [
                  {
                    id: "finish",
                    type: "function" as const,
                    function: {
                      name: "finish_board_check",
                      arguments: JSON.stringify({
                        boardStatus: available ? "available" : "signed_out",
                        historyUrl: available
                          ? isOut
                            ? "https://out.example.test/jobs"
                            : "https://good.example.test/my/applications"
                          : null,
                        matchedJobIds: [],
                        ambiguousCount: 0,
                        findings: [],
                      }),
                    },
                  },
                ],
              });
            }),
          },
        },
        new AbortController().signal,
        { trigger: "scheduled" },
      );

    expect(await runScheduled()).toBe(false);
    expect(openedUrls).toEqual([
      "https://good.example.test/jobs",
      "https://out.example.test/jobs",
    ]);
    expect(boards.getBoard("good.example.test")).toMatchObject({
      historyUrl: "https://good.example.test/my/applications",
      nextCheckAt: clock + BOARD_CHECK_INTERVAL_MS,
    });
    expect(boards.getBoard("out.example.test")).toMatchObject({
      status: "signed_out",
      signedOutAt: clock,
      nextCheckAt: clock + BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS,
    });
    expect(boards.read().nextCheckAt).toBe(clock + BOARD_CHECK_INTERVAL_MS);

    // At +6h: good.example.test opens its saved historyUrl directly; signed-out board is skipped yet stays in summary.
    openedUrls.length = 0;
    clock += BOARD_CHECK_INTERVAL_MS;
    expect(await runScheduled()).toBe(false);
    expect(openedUrls).toEqual(["https://good.example.test/my/applications"]);
    expect(boards.read().boardSummary).toContain("out.example.test · signed out");

    // When the person signs back into out.example.test, fresh last_verified_at makes it due immediately.
    openedUrls.length = 0;
    outSignedIn = true;
    clock += 60_000;
    vi.useFakeTimers({ now: clock });
    const check = vi.fn(runScheduled);
    const schedule = createReplyCheckScheduler({
      store, source: "board", check,
      isBrowserClosedByPerson: () => Promise.resolve(false),
      onChange: () => {},
    });
    try {
      schedule.wake();
      const notifySites = () =>
        store.notify({ cause: "sites", ids: [], stages: [], searchId: null });
      notifySites();
      await vi.advanceTimersByTimeAsync(1);
      expect(check).not.toHaveBeenCalled();
      store
        .sql("UPDATE job_sites SET sign_in_state='signed_in', last_verified_at=? WHERE label='Out'")
        .run(new Date(clock).toISOString());
      notifySites();
      notifySites();
      await vi.advanceTimersByTimeAsync(5);
      expect(check).toHaveBeenCalledTimes(1);
      expect(schedule.state().checking).toBe(false);
      expect(schedule.state().nextCheckAt).toBeGreaterThan(clock);
    } finally {
      schedule.shutdown();
      vi.useRealTimers();
    }
    expect(openedUrls).toEqual(["https://out.example.test/jobs"]);
    expect(boards.getBoard("out.example.test")?.status).toBe("available");
    expect(boards.read().boardSummary).not.toContain("signed out");
  });

  it("stops the sweep immediately on AI provider access failure or mid-run browser close instead of hammering remaining boards", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const repository = createJobFinderRepository(store);
    const clock = Date.UTC(2026, 11, 14, 12, 0, 0);

    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...makeJob(1, "OneCo"),
          url: "https://one.example.test/jobs/1",
          sourceId: "one",
          sourceLabel: "One",
        },
        {
          ...makeJob(2, "TwoCo"),
          url: "https://two.example.test/jobs/2",
          sourceId: "two",
          sourceLabel: "Two",
        },
      ],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    for (const id of added) {
      store
        .sql(
          "UPDATE applications SET state='submitted', submitted_at=?, updated_at=? WHERE job_id=?",
        )
        .run(clock - 86_400_000, clock - 86_400_000, id);
    }
    store
      .sql(
        "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('One','https://one.example.test/jobs',1,'browser','signed_in')",
      )
      .run();
    store
      .sql(
        "INSERT INTO job_sites(label,url,enabled,lane,sign_in_state) VALUES('Two','https://two.example.test/jobs',1,'browser','signed_in')",
      )
      .run();

    const boards = createReplyScheduleStore(store, "board");
    boards.setEnabled(true, clock);

    let browserClosed = false;
    const openedUrls: string[] = [];
    await expect(
      checkApplicationBoards(
        {
          store,
          repository,
          now: () => clock,
          isBrowserClosedByPerson: () => browserClosed,
          browser: {
            withTaskPage: (options) => {
              openedUrls.push(options.url);
              browserClosed = true;
              return Promise.reject(new Error("You closed the Job Finder browser."));
            },
          },
          aiClient: {
            getStatus: () => ({
              ...createDeterministicJobFinderAiClient().getStatus(),
              ready: true,
              model: "test-model",
              modelContextWindowTokens: 128_000,
            }),
            chatWithTools: vi.fn(),
          },
        },
        new AbortController().signal,
        { trigger: "scheduled" },
      ),
    ).rejects.toThrow("Browser closed by person.");
    expect(openedUrls).toEqual(["https://one.example.test/jobs"]);
    expect(boards.getBoard("one.example.test")).toBeNull();
    expect(boards.getBoard("two.example.test")).toBeNull();

    // AI provider access failure also stops after the first board instead of burning calls on Two.
    openedUrls.length = 0;
    browserClosed = false;
    const aiResult = await checkApplicationBoards(
      {
        store,
        repository,
        now: () => clock,
        browser: {
          withTaskPage: async (options, run) => {
            openedUrls.push(options.url);
            const outcome = await run(fakeMechanics(options.url), options.signal);
            return { value: outcome.value, tabId: null };
          },
        },
        aiClient: {
          getStatus: () => ({
            ...createDeterministicJobFinderAiClient().getStatus(),
            ready: true,
            model: "test-model",
            modelContextWindowTokens: 128_000,
          }),
          chatWithTools: vi.fn(() =>
            Promise.reject(new AiProviderNotConfiguredError()),
          ),
        },
      },
      new AbortController().signal,
      { trigger: "scheduled" },
    );
    expect(aiResult).toBe(false);
    expect(openedUrls).toEqual(["https://one.example.test/jobs"]);
    expect(boards.getBoard("one.example.test")).toBeNull();
    expect(boards.getBoard("two.example.test")).toBeNull();
    expect(boards.read().boardSummary).toContain("AI access was refused");
  });
});

describe("createReplyCheckService", () => {
  it("stores date-only replies on the day the mailbox showed, not when the check finished", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-reply-service-dates-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const { store, repository, ids } = createFixture(2, dbPath);
    await repository.saveProfile({
      ...(await repository.getProfile()),
      timeZone: "Europe/Berlin",
    });
    const finishedAt = Date.parse("2026-12-14T19:20:36.578Z");
    const mailboxUrl = "http://127.0.0.1:47950/reply-mailbox/service/inbox";
    const service = createReplyCheckService({
      store,
      repository,
      browser: {
        withTaskPage: async (options, run) => {
          const outcome = await run(fakeMechanics(mailboxUrl), options.signal);
          return { value: outcome.value, tabId: null };
        },
      },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn(() =>
          Promise.resolve({
            content: "",
            toolCalls: [{
              id: "finish-dates",
              type: "function" as const,
              function: {
                name: "finish_reply_check",
                arguments: JSON.stringify({
                  mailboxStatus: "available",
                  statusNote: null,
                  // The inbox list shows only "Dec 14" and "Dec 13" for these rows.
                  findings: [
                    {
                      jobId: ids[0]!, outcome: "rejected", title: "Not moving forward",
                      receivedAt: null,
                      messageRef: { messageDate: "2026-12-14", subjectKey: "Your application" },
                    },
                    {
                      jobId: ids[1]!, outcome: "replied", title: "Recruiter question",
                      receivedAt: null,
                      messageRef: { messageDate: "2026-12-13", subjectKey: "Quick question" },
                    },
                  ],
                  ambiguous: [],
                }),
              },
            }],
          }),
        ),
      },
      resolveMailboxUrl: () => mailboxUrl,
      now: () => finishedAt,
    });

    const result = await service.checkReplies({ trigger: "manual" });
    expect(result).toMatchObject({ status: "completed", addedEvents: 2 });
    expect(Date.parse(result.finishedAt!)).toBe(finishedAt);
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const tracker = createTrackerStore(reopened);
    const replies = ids.map((jobId) =>
      tracker.events(jobId).find((event) => event.kind === "reply"),
    );
    expect(replies).toMatchObject([
      { at: "2026-12-14T11:00:00.000Z", atPrecision: "day" },
      { at: "2026-12-13T11:00:00.000Z", atPrecision: "day" },
    ]);
    expect(tracker.getRow(ids[0]!)).toMatchObject({
      status: "rejected",
      statusAt: "2026-12-14T11:00:00.000Z",
    });
  });

  it("never starts background work on creation and returns no_applications when nothing is sent", async () => {
    const { store, repository, now } = createFixture(0);
    const withTaskPage = vi.fn();
    const service = createReplyCheckService({
      store,
      repository,
      browser: { withTaskPage },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn(),
      },
      now: () => now,
    });

    expect(service.isRunning()).toBe(false);
    expect(withTaskPage).not.toHaveBeenCalled();

    const result = await service.checkReplies({ trigger: "scheduled" });
    expect(result.status).toBe("completed");
    expect(result.availability).toBe("no_applications");
    expect(result.checkedApplications).toBe(0);
    expect(withTaskPage).not.toHaveBeenCalled();
  });

  it("runs single-flight end-to-end check, respects trigger semantics, dedupes repeats, and supports Undo", async () => {
    const { store, repository, tracker, ids, now } = createFixture(2);
    const onExplicitUserStart = vi.fn();
    const mailboxUrl = "http://127.0.0.1:47950/reply-mailbox/service/inbox";
    let calls = 0;

    const withTaskPage: NonNullable<BrowserSessionRuntime["withTaskPage"]> =
      async (options, run) => {
        calls += 1;
        expect(options.privatePage).toBe(true);
        expect(options.url).toBe(mailboxUrl);
        const outcome = await run(fakeMechanics(mailboxUrl), options.signal);
        expect(outcome.keepOpen).toBe(false);
        return { value: outcome.value, tabId: null };
      };

    const chatWithTools = vi.fn(() =>
      Promise.resolve({
        content: "",
        toolCalls: [
          {
            id: "finish-1",
            type: "function" as const,
            function: {
              name: "finish_reply_check",
              arguments: JSON.stringify({
                mailboxStatus: "available",
                statusNote: null,
                findings: [
                  {
                    jobId: ids[0]!,
                    outcome: "interview",
                    title: "Technical interview with Acme",
                    summary: "45-minute technical interview scheduled.",
                    receivedAt: new Date(now - 3_600_000).toISOString(),
                    dueAt: new Date(now + 86_400_000).toISOString(),
                    place: "Google Meet",
                    messageRef: {
                      messageDate: "2026-12-14",
                      senderHint: "acme.example",
                      subjectKey: "Interview with Acme",
                    },
                  },
                ],
                ambiguous: [{
                  candidateJobIds: [ids[0]!, ids[1]!],
                  company: "Private mailbox text",
                  reason: "Private mailbox explanation",
                }],
              }),
            },
          },
        ],
      }),
    );

    const service = createReplyCheckService({
      store,
      repository,
      browser: { withTaskPage },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools,
      },
      resolveMailboxUrl: () => mailboxUrl,
      onExplicitUserStart,
      now: () => now,
    });

    // Concurrent calls share one in-flight run
    const [first, joined] = await Promise.all([
      service.checkReplies({ trigger: "manual" }),
      service.checkReplies({ trigger: "manual" }),
    ]);
    expect(calls).toBe(1);
    expect(onExplicitUserStart).toHaveBeenCalledTimes(1);
    expect(first.status).toBe("completed");
    expect(first.updatedApplications).toBe(1);
    expect(first.undoId).not.toBeNull();
    expect(joined).toEqual(first);
    expect(tracker.getRow(ids[0]!)?.status).toBe("interview");

    // Scheduled trigger does NOT call onExplicitUserStart, and repeat check dedupes
    const repeat = await service.checkReplies({ trigger: "scheduled" });
    expect(onExplicitUserStart).toHaveBeenCalledTimes(1);
    expect(repeat.updatedApplications).toBe(0);
    expect(repeat.addedEvents).toBe(0);
    expect(repeat.undoId).toBeNull();
    expect(repeat.summary).not.toContain("No new employer replies");
    expect(service.getStatus().possibleMatches?.map((match) => match.roles)).toEqual([[
      { jobId: ids[0], company: "Acme Corp", title: "Role 1" },
      { jobId: ids[1], company: "Beacon Labs", title: "Role 2" },
    ]]);
    expect(JSON.stringify(tracker.replyCheckStatus())).not.toContain("Private mailbox");

    const [one, all] = await Promise.all([
      service.checkReplies({ jobIds: [ids[0]!] }),
      service.checkReplies({ trigger: "scheduled" }),
    ]);
    expect(one.checkedApplications).toBe(1);
    // The earlier reply for both roles still waits; this check adds one for the first.
    expect(one.possibleMatches?.map((match) => match.roles.map((role) => role.jobId)))
      .toEqual([[ids[0], ids[1]], [ids[0]]]);
    expect(all.checkedApplications).toBe(2);
    expect(calls).toBe(4);

    const previous = service.getStatus();
    const stop = new AbortController();
    const interrupted = service.checkReplies({ trigger: "scheduled", signal: stop.signal });
    stop.abort();
    await interrupted;
    expect(calls).toBe(4);
    expect(service.getStatus()).toEqual(previous);

    // Undo reverts cleanly
    const undone = tracker.undoChange(first.undoId!);
    expect(undone.changed).toBeGreaterThan(0);
    expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
  });

  it("lets the person assign or dismiss a reply that could match two roles, and keeps unsettled ones through quiet checks", async () => {
    const { store, repository, tracker, ids, now } = createFixture(2);
    const [first, second] = ids as [number, number];
    // Two roles at one employer, as with the person's real G2i and Enode replies.
    store.sql("UPDATE jobs SET company = 'G2i' WHERE id IN (?, ?)").run(first, second);
    const mailboxUrl = "http://127.0.0.1:47950/reply-mailbox/service/inbox";
    const reply = (subjectKey: string, outcome: ReplyCheckOutcome) => ({
      candidateJobIds: [first, second],
      company: "G2i",
      reason: "Private explanation quoting the mailbox",
      outcome,
      title: outcome === "rejected" ? "Application closed" : "Interview invitation",
      summary: "Paraphrased update.",
      receivedAt: new Date(now - 3_600_000).toISOString(),
      dueAt: null,
      place: null,
      messageRef: { messageDate: "2026-12-14", senderHint: "private.example", subjectKey },
    });
    const results: unknown[] = [
      { mailboxStatus: "available", findings: [], ambiguous: [
        reply("Private subject one", "interview"),
        reply("Private subject two", "rejected"),
      ] },
      { mailboxStatus: "available", findings: [], ambiguous: [
        reply("Private subject one", "interview"),
        reply("Private subject two", "rejected"),
      ] },
      { mailboxStatus: "available", findings: [], ambiguous: [] },
    ];
    const chatWithTools = vi.fn(() => Promise.resolve({
      content: "",
      toolCalls: [{
        id: "finish",
        type: "function" as const,
        function: { name: "finish_reply_check", arguments: JSON.stringify(results.shift()) },
      }],
    }));
    const service = createReplyCheckService({
      store,
      repository,
      browser: {
        withTaskPage: async (options, run) => {
          const outcome = await run(fakeMechanics(mailboxUrl), options.signal);
          return { value: outcome.value, tabId: null };
        },
      },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools,
      },
      resolveMailboxUrl: () => mailboxUrl,
      now: () => now,
    });
    const run = createTrackerCommandRunner(store);

    const found = await service.checkReplies();
    expect(found).toMatchObject({ status: "completed", ambiguousCount: 2, updatedApplications: 0 });
    expect(JSON.stringify(found)).not.toContain("Private subject");
    expect(JSON.stringify(tracker.replyCheckStatus())).not.toContain("Private");
    const [interview, closed] = found.possibleMatches!;
    expect(interview).toMatchObject({ outcome: "interview", title: "Interview invitation" });
    expect(interview!.roles.map((role) => role.jobId)).toEqual([first, second]);

    const assigned = await run("resolve_possible_match", { id: interview!.id, jobId: second });
    expect(assigned).toMatchObject({ resolved: true, update: { jobId: second, statusAfter: "interview" } });
    expect(tracker.getRow(first)?.status).toBe("applied");
    expect(tracker.getRow(second)?.status).toBe("interview");
    expect(await run("list_reply_changes", {})).toMatchObject([
      { undoId: assigned.undoId, jobId: second, automatic: false, assigned: true },
    ]);
    expect(await run("resolve_possible_match", { id: closed!.id, jobId: null }))
      .toEqual({ resolved: true, update: null, undoId: null, undoCount: 0 });

    // The model reports both messages again; neither comes back.
    const again = await service.checkReplies({ trigger: "scheduled" });
    expect(again).toMatchObject({ ambiguousCount: 0, updatedApplications: 0, ambiguous: [] });
    expect(again.possibleMatches).toBeUndefined();
    expect(again.changesToReview).toEqual({ count: 1, through: assigned.undoId });
    expect(tracker.getRow(first)?.status).toBe("applied");

    // Undo reverts the assigned role AND restores the ambiguous reply so it can be reassigned or dismissed.
    expect((await run("undo_tracker_change", { undoId: assigned.undoId!, jobId: second })).changed)
      .toBeGreaterThan(0);
    expect(tracker.getRow(second)?.status).toBe("applied");
    expect(service.getStatus().changesToReview).toBeUndefined();
    const [restored] = service.getStatus().possibleMatches!;
    expect(restored).toMatchObject({ outcome: "interview", title: "Interview invitation", summary: "Paraphrased update." });
    expect(await run("resolve_possible_match", { id: restored!.id, jobId: null }))
      .toEqual({ resolved: true, update: null, undoId: null, undoCount: 0 });
    expect(service.getStatus().possibleMatches).toBeUndefined();

    // A later quiet check keeps a reply still waiting and an unreviewed change.
    tracker.recordAmbiguousReplies({ items: [reply("Private subject three", "replied")], now });
    const batch = tracker.applyReplyFindings({
      now,
      findings: [{
        jobId: first, outcome: "replied", title: "Reply", summary: null, receivedAt: null, dueAt: null,
        place: null, rescheduleEventId: null, cancelEventIds: [],
        messageRef: { messageDate: "2026-12-13", subjectKey: "Another" },
      }],
    });
    const quiet = await service.checkReplies();
    expect(quiet).toMatchObject({ status: "completed", ambiguousCount: 0, updatedApplications: 0, undoId: null });
    expect(quiet.summary).toBe("No new employer replies found. 1 earlier reply still needs a role.");
    expect(quiet.possibleMatches?.map((match) => match.outcome)).toEqual(["replied"]);
    expect(quiet.changesToReview).toEqual({ count: 1, through: batch.undoId });
    expect(tracker.reviewReplyChanges(batch.undoId!).changesToReview).toBeUndefined();
    expect(await run("list_reply_changes", {})).toHaveLength(1);
  });

  it("reports unavailable mailbox when signed out and reconciles stale running status on boot", async () => {
    const { store, repository, tracker, now } = createFixture(1);
    tracker.saveReplyCheckStatus({
      status: "running",
      startedAt: new Date(now - 60_000).toISOString(),
      finishedAt: null,
      checkedApplications: 1,
      updatedApplications: 0,
      addedEvents: 0,
      updatedEvents: 0,
      ambiguousCount: 0,
      undoId: null,
      availability: null,
      summary: "Interrupted",
      error: null,
    });

    const withTaskPage: NonNullable<BrowserSessionRuntime["withTaskPage"]> =
      async (options, run) => {
        const outcome = await run(
          fakeMechanics("https://accounts.google.com/v3/signin"),
          options.signal,
        );
        return { value: outcome.value, tabId: null };
      };

    const service = createReplyCheckService({
      store,
      repository,
      browser: { withTaskPage },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn(() =>
          Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "f1",
                type: "function" as const,
                function: {
                  name: "finish_reply_check",
                  arguments: JSON.stringify({
                    mailboxStatus: "signed_out",
                    statusNote: "Your mailbox is signed out in Nestor's browser.",
                    findings: [],
                    ambiguous: [],
                  }),
                },
              },
            ],
          }),
        ),
      },
      now: () => now,
    });

    // Stale running status reconciled immediately without launching work
    expect(service.getStatus().status).toBe("failed");

    const signedOut = await service.checkReplies({ trigger: "manual" });
    expect(signedOut.status).toBe("unavailable");
    expect(signedOut.availability).toBe("signed_out");
    expect(signedOut.summary).toContain("signed out");
  });

  it("starts from the last full check, reopens the mailbox that worked, and records usage as reply checking", async () => {
    const { store, repository, ids, now } = createFixture(2);
    const opened: string[] = [];
    let openTab: string | null = "https://outlook.live.com/mail/0/inbox/id/AQMkADAwATM0";
    let clock = now;
    const withTaskPage: NonNullable<BrowserSessionRuntime["withTaskPage"]> =
      async (options, run) => {
        opened.push(options.url ?? "");
        const outcome = await run(fakeMechanics(options.url ?? ""), options.signal);
        return { value: outcome.value, tabId: null };
      };
    const facts: Array<{ lastCompletedCheckAt: string | null }> = [];
    const purposes: Array<string | null | undefined> = [];
    const chatWithTools = vi.fn((messages: Array<{ content?: unknown }>) => {
      purposes.push(getModelUsageContext().purpose);
      facts.push(JSON.parse(String(messages[1]?.content)) as { lastCompletedCheckAt: string | null });
      return Promise.resolve({
        content: "",
        toolCalls: [
          {
            id: "finish",
            type: "function" as const,
            function: {
              name: "finish_reply_check",
              arguments: JSON.stringify({ mailboxStatus: "available", findings: [], ambiguous: [] }),
            },
          },
        ],
      });
    });
    const profile = await repository.getProfile();
    const service = createReplyCheckService({
      store,
      repository: {
        getProfile: () =>
          Promise.resolve({
            ...profile,
            email: "riley@yahoo.com",
            applicationIdentity: { ...profile.applicationIdentity, preferredEmail: null },
          }),
      },
      browser: { withTaskPage },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools,
      },
      resolveMailboxUrl: () => openTab,
      now: () => clock,
    });

    await service.checkReplies({ jobIds: [ids[0]!] });
    expect(facts[0]?.lastCompletedCheckAt).toBeNull();
    openTab = null;
    clock = now + 60_000;
    // A check of one role is not a check of every application.
    await service.checkReplies();
    expect(facts[1]?.lastCompletedCheckAt).toBeNull();
    clock = now + 120_000;
    await service.checkReplies({ trigger: "scheduled" });
    expect(facts[2]?.lastCompletedCheckAt).toBe(new Date(now + 60_000).toISOString());

    // Without an open mailbox tab, the Outlook mailbox that worked reopens.
    expect(opened).toEqual([
      "https://outlook.live.com/mail/0/inbox/id/AQMkADAwATM0",
      "https://outlook.live.com/mail/",
      "https://outlook.live.com/mail/",
    ]);
    expect(new Set(purposes)).toEqual(new Set(["reply_check"]));
  });

  it("opens the webmail for the intended address when nothing has worked yet, never a local replica", async () => {
    const { store, repository, now } = createFixture(1);
    const opened: string[] = [];
    const withTaskPage: NonNullable<BrowserSessionRuntime["withTaskPage"]> =
      async (options, run) => {
        opened.push(options.url ?? "");
        const outcome = await run(fakeMechanics(options.url ?? ""), options.signal);
        return { value: outcome.value, tabId: null };
      };
    const profile = await repository.getProfile();
    const service = createReplyCheckService({
      store,
      repository: {
        getProfile: () =>
          Promise.resolve({
            ...profile,
            email: "riley@proton.me",
            applicationIdentity: { ...profile.applicationIdentity, preferredEmail: null },
          }),
      },
      browser: { withTaskPage },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools: vi.fn(() =>
          Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "finish",
                type: "function" as const,
                function: {
                  name: "finish_reply_check",
                  arguments: JSON.stringify({ mailboxStatus: "available", findings: [], ambiguous: [] }),
                },
              },
            ],
          }),
        ),
      },
      now: () => now,
    });
    await service.checkReplies({ mailboxUrl: "http://127.0.0.1:47950/reply-mailbox/x/inbox" });
    await service.checkReplies();
    expect(opened).toEqual([
      "http://127.0.0.1:47950/reply-mailbox/x/inbox",
      "https://mail.proton.me/",
    ]);
    expect(createTrackerStore(store).replyCheckMemory().mailboxUrl).toBe("https://mail.proton.me/");
  });
});

describe("receipts for sent applications", () => {
  it("records the receipts a mailbox check found and keeps looking for the rest", async () => {
    const { store, repository, tracker, ids, now } = createFixture(2);
    const [first, second] = ids as [number, number];
    const mailboxUrl = "http://127.0.0.1:47950/reply-mailbox/service/inbox";
    const facts: unknown[][][] = [];
    const results: unknown[] = [
      {
        mailboxStatus: "available",
        findings: [],
        ambiguous: [],
        receipts: [
          {
            jobId: first,
            result: "receipt_observed",
            receivedAt: new Date(now - 86_400_000 + 900_000).toISOString(),
          },
        ],
      },
      { mailboxStatus: "available", findings: [], ambiguous: [] },
    ];
    const chatWithTools = vi.fn((messages: { content?: unknown }[]) => {
      facts.push(
        (JSON.parse(String(messages[1]?.content)) as { trackedApplications: unknown[][] })
          .trackedApplications,
      );
      return Promise.resolve({
        content: "",
        toolCalls: [{
          id: "finish",
          type: "function" as const,
          function: { name: "finish_reply_check", arguments: JSON.stringify(results.shift()) },
        }],
      });
    });
    const service = createReplyCheckService({
      store,
      repository,
      browser: {
        withTaskPage: async (options, run) => {
          const outcome = await run(fakeMechanics(mailboxUrl), options.signal);
          return { value: outcome.value, tabId: null };
        },
      },
      aiClient: {
        getStatus: () => ({
          ...createDeterministicJobFinderAiClient().getStatus(),
          ready: true,
          model: "test-model",
          modelContextWindowTokens: 128_000,
        }),
        chatWithTools,
      },
      resolveMailboxUrl: () => mailboxUrl,
      now: () => now,
    });

    const found = await service.checkReplies({ trigger: "scheduled" });
    expect(found).toMatchObject({ status: "completed", updatedApplications: 0 });
    expect(found.summary).toBe(
      "No new employer replies found. Found receipts for 1 sent application.",
    );
    const receiptState = () =>
      Object.fromEntries(
        tracker.eligibleApplicationsForReplyCheck().map((app) => [app.jobId, app.mailboxReceipt]),
      );
    expect(receiptState()).toEqual({ [first]: "receipt_observed", [second]: "awaiting" });
    // A receipt is not a reply: the tracker stage stays where it was.
    expect(tracker.getRow(first)?.status).toBe("applied");

    // The next check is told which receipt is still to look for.
    await service.checkReplies({ trigger: "scheduled" });
    const receiptColumn = (rows: unknown[][]) =>
      Object.fromEntries(rows.map((row) => [Number(row[0]), row.at(-1)] as const));
    expect(receiptColumn(facts.at(-1)!)).toEqual({
      [first]: "receipt_observed",
      [second]: "awaiting",
    });
    expect(receiptState()[second]).toBe("awaiting");
  });
});
