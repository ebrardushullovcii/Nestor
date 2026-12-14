import {
  createDeterministicJobFinderAiClient,
  getModelUsageContext,
} from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplyRawPageHands, FoundJob } from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createJobFinderRepository,
  createTrackerStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReplyCheckService } from "./reply-check-service";

const stores: JobStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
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

function createFixture(sentCount = 2) {
  const store = openJobStore(":memory:");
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

describe("createReplyCheckService", () => {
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
    expect(service.getStatus().possibleMatches).toEqual([[
      { jobId: ids[0], company: "Acme Corp", title: "Role 1" },
      { jobId: ids[1], company: "Beacon Labs", title: "Role 2" },
    ]]);
    expect(JSON.stringify(tracker.replyCheckStatus())).not.toContain("Private mailbox");

    const [one, all] = await Promise.all([
      service.checkReplies({ jobIds: [ids[0]!] }),
      service.checkReplies({ trigger: "scheduled" }),
    ]);
    expect(one.checkedApplications).toBe(1);
    expect(one.possibleMatches?.[0]?.map((role) => role.jobId)).toEqual([ids[0]]);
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
