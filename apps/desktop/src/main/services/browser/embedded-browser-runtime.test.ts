import {
  createStubBrowserSessionRuntime,
  type AgentDiscoveryOptions,
  type BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  DiscoveryRunResultSchema,
} from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";
import type { Page } from "playwright";

import type { EmbeddedBrowser } from "./embedded-browser";
import {
  resolveSourceAccessProbeTab,
  withEmbeddedBrowserActivity,
} from "./embedded-browser-runtime";
import { describeApplicationPreparationProgress } from "@nestor/job-finder";

describe("embedded task pages", () => {
  test.each(["task", "unclaimed", null, "takeover"])(
    "parks only the exact live claim and forwards browser cancellation (%s)",
    async (identity) => {
      const url = "https://site.test/account";
      const label = "Review account";
      const signal = new AbortController().signal;
      const host = new AbortController();
      const page = { isClosed: () => false } as Page;
      const claim = vi.fn();
      const parkTab = vi.fn();
      const showTab = vi.fn(() => true);
      const command = vi.fn();
      const listAgentCredentials = vi.fn(() =>
        Promise.resolve({
          credentials: [],
          available: true,
          message: "",
        }),
      );
      const runAutomation: EmbeddedBrowser["runAutomation"] = (
        title,
        parent,
        work,
        options,
      ) => {
        expect(title).toBe(label);
        expect(parent).toBe(signal);
        expect(options).toEqual({ cleanupOnFinish: true });
        return work(host.signal, vi.fn(), claim, () =>
          Promise.resolve(["task", "popup"]),
        );
      };
      const runtime = withEmbeddedBrowserActivity(
        {
          ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
          async withTaskPage(options, run) {
            const adapter = options.host!;
            await adapter.onAutomationPage!(page);
            await adapter.listSavedCredentials!(url);
            const result = await run(
              {} as Parameters<typeof run>[0],
              options.signal,
            );
            return {
              value: result.value,
              tabId: result.keepOpen ? await adapter.parkPage(page) : null,
            };
          },
        },
        {
          runAutomation,
          getState: () => ({
            tabs: [
              { id: "unclaimed", url },
              { id: "task", url },
              { id: "popup", url: "https://site.test/step" },
            ],
          }),
          identifyAutomationPage: (candidate: Page) => {
            expect(candidate).toBe(page);
            if (identity === "takeover") {
              host.abort();
              return Promise.resolve("task");
            }
            return Promise.resolve(identity);
          },
          listAgentCredentials,
          parkTab,
          showTab,
          command,
        } as unknown as EmbeddedBrowser,
      );
      const pending = runtime.withTaskPage!(
        { url, label, signal },
        (_, received) => {
          expect(received).toBe(host.signal);
          return Promise.resolve({ value: 42, keepOpen: true });
        },
      );
      if (identity === "takeover") {
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      } else {
        const result = await pending;
        expect(result).toEqual({
          value: 42,
          tabId: identity === "task" ? "task" : null,
        });
        if (result.tabId) {
          await runtime.openSession("target_site", { tabId: result.tabId });
          expect(showTab).toHaveBeenCalledWith("task");
          expect(command).not.toHaveBeenCalled();
        }
      }
      expect(claim).toHaveBeenCalledWith(page);
      expect(listAgentCredentials).toHaveBeenCalledWith("task");
      if (identity === "task")
        expect(parkTab).toHaveBeenCalledWith(
          "task",
          expect.objectContaining({ kind: "user_action", title: label }),
        );
      else expect(parkTab).not.toHaveBeenCalled();
    },
  );
});

describe("withEmbeddedBrowserActivity", () => {
  test.each([
    {
      url: "https://site.test/signin?stage=signin#form",
      tabs: [{ id: "owned", url: "https://site.test/signin" }],
      expected: true,
    },
    {
      url: "https://site.test/signin?stage=signin",
      tabs: [{ id: "owned", url: "https://site.test/signin?other=1" }],
      expected: true,
    },
    {
      url: "https://site.test/signin",
      tabs: [{ id: "owned", url: "https://site.test:444/signin" }],
      expected: false,
    },
    {
      url: "https://site.test/signin",
      tabs: [{ id: "owned", url: "http://site.test/signin" }],
      expected: false,
    },
    {
      url: "https://site.test/signin",
      tabs: [{ id: "owned", url: "https://other.site.test/signin" }],
      expected: false,
    },
    {
      url: "https://site.test/signin",
      tabs: [{ id: "unowned", url: "https://site.test/signin" }],
      expected: false,
    },
    {
      url: "https://site.test/signin",
      tabs: [{ id: "owned", url: "https://site.test/register" }],
      expected: false,
    },
    {
      url: "https://site.test/signin",
      tabs: [
        { id: "owned", url: "https://site.test/signin" },
        { id: "second", url: "https://site.test/signin" },
      ],
      expected: false,
    },
    {
      url: "invalid",
      tabs: [{ id: "owned", url: "invalid" }],
      expected: false,
    },
  ])(
    "saved credentials require one owned exact-origin path: $url / $tabs",
    async ({ url, tabs, expected }) => {
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      const result = DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: "2026-09-12T10:00:00.000Z",
        completedAt: "2026-09-12T10:00:01.000Z",
        querySummary: "Synthetic",
        warning: null,
        inventoryCompleteness: "complete",
        jobs: [],
      });
      const prepare = vi.fn(() => Promise.resolve(true));
      const runAutomation: EmbeddedBrowser["runAutomation"] = (
        _label,
        _signal,
        work,
      ) =>
        work(new AbortController().signal, vi.fn(), vi.fn(), () =>
          Promise.resolve(["owned", "second"]),
        );
      const wrapped = withEmbeddedBrowserActivity(
        {
          ...base,
          runAgentDiscovery: async (_source, options) => {
            expect(await options.prepareBrowserCredentials!(url)).toBe(
              expected,
            );
            return result;
          },
        },
        {
          getState: () => ({ tabs }),
          prepareAgentCredentials: prepare,
          runAutomation,
        } as unknown as EmbeddedBrowser,
      );
      await wrapped.runAgentDiscovery!("target_site", {
        siteLabel: "Synthetic",
        protectedPages: [],
      } as unknown as AgentDiscoveryOptions);
      expect(prepare).toHaveBeenCalledTimes(expected ? 1 : 0);
      if (expected) expect(prepare).toHaveBeenCalledWith("owned");
    },
  );

  // Live Batch 3 (EverAI #726, Netguru #728): a form waiting only on Needs
  // you answers or an eligibility choice is marked so its page closes as soon
  // as it can be reclaimed; Ready forms and live site steps are not.
  test.each([
    { state: "paused", blocker: "missing_candidate_answer", questionOnly: true },
    { state: "paused", blocker: "missing_candidate_answer", questionOnly: false, saved: true },
    { state: "paused", blocker: null, questionOnly: true },
    { state: "paused", blocker: "requires_manual_review", questionOnly: false },
    { state: "paused", blocker: "site_login_required", questionOnly: false },
    { state: "ready", blocker: null, questionOnly: false },
  ] as const)(
    "a $state page with blocker $blocker is marked question-only: $questionOnly",
    async (scenario) => {
      const { state, blocker, questionOnly } = scenario;
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      const result = ApplyExecutionResultSchema.parse({
        state,
        summary: "Filled what the profile answers",
        detail: "Filled what the profile answers",
        submittedAt: null,
        outcome: null,
        questions: [],
        blocker: blocker
          ? {
              code: blocker,
              userActionKind: null,
              summary: "Waiting",
              detail: "Waiting",
              questionIds: [],
              sourceDebugEvidenceRefIds: [],
              url: "https://site.test/apply",
            }
          : null,
        consentDecisions: [],
        replay: {
          sourceInstructionArtifactId: null,
          sourceDebugEvidenceRefIds: [],
          lastUrl: "https://site.test/apply",
          checkpointUrls: [],
        },
        checkpoints: [],
        visualEvidence: [],
        visualObservationSets: [],
        visualCheckpoints: [],
        nextActionLabel: "Answer in Needs you",
      });
      const markPreparedForm = vi.fn(() => true);
      const browser: Pick<
        EmbeddedBrowser,
        | "runAutomation"
        | "setApplicationTabLabel"
        | "markFinishedTabs"
        | "markPreparedForm"
        | "requestAttention"
      > = {
        runAutomation: (_label, _signal, work) =>
          work(new AbortController().signal, vi.fn(), vi.fn(), () =>
            Promise.resolve(["native-tab"]),
          ),
        setApplicationTabLabel: vi.fn(),
        markFinishedTabs: vi.fn(),
        markPreparedForm,
        requestAttention: vi.fn(),
      };
      const wrapped = withEmbeddedBrowserActivity(
        {
          ...base,
          hasSavedApplicationForm: () => "saved" in scenario && scenario.saved,
          executeApplicationFlow: () => Promise.resolve(result),
        },
        browser as EmbeddedBrowser,
      );
      await wrapped.executeApplicationFlow("target_site", {
        applicationPageBindingKey: "waiting-attempt",
        job: { title: "Synthetic role", company: "Synthetic", location: "" },
      } as unknown as Parameters<
        BrowserSessionRuntime["executeApplicationFlow"]
      >[1]);
      if (questionOnly)
        expect(markPreparedForm).toHaveBeenCalledExactlyOnceWith(
          "waiting-attempt",
          { questionOnly: true },
        );
      else
        expect(markPreparedForm).toHaveBeenCalledExactlyOnceWith(
          "waiting-attempt",
        );
    },
  );

  test.each([
    { state: "failed", retain: true, live: true, kept: true },
    { state: "failed", retain: true, live: false, kept: false },
    { state: "failed", retain: false, live: true, kept: false },
    { state: "submitted", retain: true, live: true, kept: false },
    { state: "unsupported", retain: false, live: false, kept: false },
  ] as const)(
    "native terminal cleanup respects only a live confirmed failed-page retention: $state / $retain / $live",
    async ({ state, retain, live, kept }) => {
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      const result = ApplyExecutionResultSchema.parse({
        state,
        summary: "Nestor could not read this form",
        detail: "Try again.",
        submittedAt: null,
        outcome: null,
        questions: [],
        blocker: null,
        consentDecisions: [],
        replay: {
          sourceInstructionArtifactId: null,
          sourceDebugEvidenceRefIds: [],
          lastUrl: "https://site.test/apply",
          checkpointUrls: [],
        },
        checkpoints: [],
        visualEvidence: [],
        visualObservationSets: [],
        visualCheckpoints: [],
        nextActionLabel: "Try again",
      });
      const executeApplicationFlow = vi.fn<
        BrowserSessionRuntime["executeApplicationFlow"]
      >((_source, input) => {
        if (state === "failed")
          input.shouldRetainFailedApplicationPage?.(result);
        return Promise.resolve(result);
      });
      const markFinishedTabs = vi.fn();
      const markPreparedForm = vi.fn(() => true);
      const browser: Pick<
        EmbeddedBrowser,
        | "runAutomation"
        | "setApplicationTabLabel"
        | "markFinishedTabs"
        | "markPreparedForm"
      > = {
        runAutomation: (_label, _signal, work) =>
          work(new AbortController().signal, vi.fn(), vi.fn(), () =>
            Promise.resolve(["native-tab"]),
          ),
        setApplicationTabLabel: vi.fn(),
        markFinishedTabs,
        markPreparedForm,
      };
      const wrapped = withEmbeddedBrowserActivity(
        {
          ...base,
          executeApplicationFlow,
          hasApplicationPageBinding: () => Promise.resolve(live),
        },
        browser as EmbeddedBrowser,
      );
      const input = {
        applicationPageBindingKey: "failed-attempt",
        job: {
          title: "Synthetic role",
          company: "Synthetic company",
          location: "Berlin",
        },
        shouldRetainFailedApplicationPage: () => retain,
      } as unknown as Parameters<
        BrowserSessionRuntime["executeApplicationFlow"]
      >[1];
      await wrapped.executeApplicationFlow("target_site", input);
      if (kept) {
        expect(markFinishedTabs).not.toHaveBeenCalled();
        expect(markPreparedForm).toHaveBeenCalledExactlyOnceWith(
          "failed-attempt",
        );
      } else {
        expect(markFinishedTabs).toHaveBeenCalledExactlyOnceWith([
          "native-tab",
        ]);
        expect(markPreparedForm).not.toHaveBeenCalled();
      }
    },
  );

  test("Open shows only the exact binding adopted during restoration", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    let restored = false;
    const showTab = vi.fn(() => true);
    const focus = vi.fn(() => {
      restored = true;
      return Promise.resolve(true);
    });
    const wrapped = withEmbeddedBrowserActivity(
      { ...base, focusApplicationPageBinding: focus },
      {
        getApplicationTabIds: (key: string) =>
          restored && key === "wanted" ? ["restored-wanted"] : [],
        showTab,
        releaseOwnedTabs: vi.fn(),
      } as unknown as EmbeddedBrowser,
    );
    expect(
      await wrapped.focusApplicationPageBinding!("target_site", "wanted"),
    ).toBe(true);
    expect(showTab).toHaveBeenCalledExactlyOnceWith("restored-wanted");
    showTab.mockClear();
    expect(
      await wrapped.focusApplicationPageBinding!("target_site", "missing"),
    ).toBe(false);
    expect(showTab).not.toHaveBeenCalled();
  });
  test("rendered reads preserve readiness and page callbacks through the activity adapter", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    const ready = vi.fn(() => true),
      onPage = vi.fn();
    const owned = {} as Page;
    const readRenderedPage = vi.fn<
      NonNullable<BrowserSessionRuntime["readRenderedPage"]>
    >(async (_url, options) => {
      await options?.onPage?.(owned);
      expect(options?.ready).toBe(ready);
      return { html: "details", finalUrl: "https://site.test/jobs/1" };
    });
    const claimPage = vi.fn(),
      claimedTabs = vi.fn();
    const browser: Pick<EmbeddedBrowser, "runAutomation"> = {
      runAutomation: (_label, _owner, work) =>
        work(new AbortController().signal, vi.fn(), claimPage, claimedTabs),
    };
    const wrapped = withEmbeddedBrowserActivity(
      { ...base, readRenderedPage },
      browser as unknown as EmbeddedBrowser,
    );
    await wrapped.readRenderedPage!("https://site.test/jobs/1", {
      ready,
      onPage,
    });
    expect(onPage).toHaveBeenCalledWith(owned);
    expect(claimPage).toHaveBeenCalledWith(owned);
    expect(claimedTabs).toHaveBeenCalledOnce();
  });
  test("a person-held native form remains live when its automation Page detaches", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    const hasApplicationPageBinding = vi.fn(() => Promise.resolve(false));
    const focusApplicationPageBinding = vi.fn(() => Promise.resolve(false));
    const closed = {
      resultId: "result",
      state: "needs_preparing" as const,
      reason: "reopen_failed" as const,
    };
    const wrapped = withEmbeddedBrowserActivity(
      {
        ...base,
        hasApplicationPageBinding,
        focusApplicationPageBinding,
        getApplicationPageState: () => Promise.resolve(closed),
        reopenApplicationPage: () => Promise.resolve(closed),
      },
      {
        getApplicationTabIds: (key: string) =>
          key === "result" ? ["native-form"] : [],
        showTab: vi.fn(() => true),
      } as unknown as EmbeddedBrowser,
    );
    await expect(
      wrapped.hasApplicationPageBinding!("target_site", "result"),
    ).resolves.toBe(true);
    await expect(
      wrapped.focusApplicationPageBinding!("target_site", "result"),
    ).resolves.toBe(true);
    await expect(
      wrapped.getApplicationPageState!("target_site", "result"),
    ).resolves.toMatchObject({ state: "open" });
    await expect(
      wrapped.reopenApplicationPage!("target_site", "result"),
    ).resolves.toMatchObject({ state: "open" });
    expect(focusApplicationPageBinding).not.toHaveBeenCalled();
    expect(hasApplicationPageBinding).not.toHaveBeenCalled();
    await expect(
      wrapped.hasApplicationPageBinding!("target_site", "other-result"),
    ).resolves.toBe(false);
    expect(hasApplicationPageBinding).toHaveBeenCalledExactlyOnceWith(
      "target_site",
      "other-result",
    );
  });

  test("terminal cleanup reaches the host even when its automation page was detached", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    const releaseApplicationPageBinding = vi.fn(() =>
      Promise.reject(new Error("Page detached")),
    );
    const releaseOwnedTabs = vi.fn();
    const wrapped = withEmbeddedBrowserActivity(
      { ...base, releaseApplicationPageBinding },
      { releaseOwnedTabs } as unknown as EmbeddedBrowser,
    );
    await expect(
      wrapped.releaseApplicationPageBinding!("target_site", "sent_result"),
    ).rejects.toThrow("Page detached");
    expect(releaseOwnedTabs).toHaveBeenCalledExactlyOnceWith("sent_result", {
      finished: true,
    });
  });

  test("terminal cleanup closes the person's completed form through the native host", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    const releaseOwnedTabs = vi.fn();
    const wrapped = withEmbeddedBrowserActivity(
      {
        ...base,
        releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      },
      { releaseOwnedTabs } as unknown as EmbeddedBrowser,
    );
    await expect(
      wrapped.releaseApplicationPageBinding!("target_site", "sent_result"),
    ).resolves.toBeUndefined();
    expect(releaseOwnedTabs).toHaveBeenCalledExactlyOnceWith("sent_result", {
      finished: true,
    });
  });

  test("a replacement attempt reclaims and transfers the host's exact tab owner", async () => {
    const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
    const transferApplicationPageBinding = vi.fn(() => Promise.resolve(true));
    const reclaimOwnedTabs = vi.fn(() => Promise.resolve(vi.fn()));
    const transferOwnedTabs = vi.fn();
    const wrapped = withEmbeddedBrowserActivity(
      { ...base, transferApplicationPageBinding },
      {
        reclaimOwnedTabs,
        transferOwnedTabs,
        completeOwnedTabReclaim: vi.fn(),
        ownerHasSendEvidence: () => false,
      } as unknown as EmbeddedBrowser,
    );
    await expect(
      wrapped.transferApplicationPageBinding!("target_site", "old", "retry"),
    ).resolves.toBe(true);
    expect(reclaimOwnedTabs).toHaveBeenCalledExactlyOnceWith("old");
    expect(transferOwnedTabs).toHaveBeenCalledExactlyOnceWith("old", "retry");
    expect(reclaimOwnedTabs.mock.invocationCallOrder[0]).toBeLessThan(
      transferApplicationPageBinding.mock.invocationCallOrder[0]!,
    );
  });

  test.each(["missing", "detached"])(
    "an unsuccessful %s page transfer restores the old tab's person handoff",
    async (outcome) => {
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      const restore = vi.fn();
      const reclaimOwnedTabs = vi.fn(() => Promise.resolve(restore));
      const transferOwnedTabs = vi.fn();
      const transferApplicationPageBinding = vi.fn(() =>
        outcome === "missing"
          ? Promise.resolve(false)
          : Promise.reject(new Error("Page detached")),
      );
      const wrapped = withEmbeddedBrowserActivity(
        { ...base, transferApplicationPageBinding },
        {
          reclaimOwnedTabs,
          transferOwnedTabs,
          ownerHasSendEvidence: () => false,
        } as unknown as EmbeddedBrowser,
      );
      const result = wrapped.transferApplicationPageBinding!(
        "target_site",
        "old",
        "next",
      );
      if (outcome === "missing") await expect(result).resolves.toBe(false);
      else await expect(result).rejects.toThrow("Page detached");
      expect(restore).toHaveBeenCalledOnce();
      expect(transferOwnedTabs).not.toHaveBeenCalled();
    },
  );

  test.each(["before reclaim", "during reclaim", "during runtime rename"])(
    "send evidence %s prevents ownership transfer without erasing the press",
    async (phase) => {
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      let pressed = phase === "before reclaim";
      const restore = vi.fn();
      const reclaimOwnedTabs = vi.fn(() => {
        if (phase === "during reclaim") pressed = true;
        return Promise.resolve(restore);
      });
      const transferApplicationPageBinding = vi.fn(() => {
        pressed = true;
        return Promise.resolve(true);
      });
      const renameApplicationPageBinding = vi.fn(async () => {});
      const transferOwnedTabs = vi.fn();
      const wrapped = withEmbeddedBrowserActivity(
        {
          ...base,
          transferApplicationPageBinding,
          renameApplicationPageBinding,
        },
        {
          ownerHasSendEvidence: () => pressed,
          reclaimOwnedTabs,
          transferOwnedTabs,
        } as unknown as EmbeddedBrowser,
      );
      await expect(
        wrapped.transferApplicationPageBinding!("target_site", "old", "next"),
      ).resolves.toBe(false);
      expect(pressed).toBe(true);
      expect(transferOwnedTabs).not.toHaveBeenCalled();
      if (phase === "before reclaim")
        expect(reclaimOwnedTabs).not.toHaveBeenCalled();
      else expect(restore).toHaveBeenCalledOnce();
      if (phase === "during runtime rename")
        expect(renameApplicationPageBinding).toHaveBeenCalledExactlyOnceWith(
          "target_site",
          "next",
          "old",
        );
    },
  );

  test.each([false, true])(
    "native-only adoption preserves handoff and rechecks a press during rename (race=%s)",
    async (race) => {
      const base = createStubBrowserSessionRuntime({
        sessions: [],
        catalog: [],
      });
      let owner = "old";
      let pressed = false;
      const personPage = { url: "https://replica.test/kept", controls: [] };
      const renameApplicationPageBinding = vi.fn(() => {
        if (race) pressed = true;
        return Promise.resolve();
      });
      const reclaimOwnedTabs = vi.fn();
      const wrapped = withEmbeddedBrowserActivity(
        { ...base, renameApplicationPageBinding },
        {
          getApplicationTabIds: (key: string) =>
            owner === key ? ["kept"] : [],
          ownerHasSendEvidence: () => pressed,
          transferOwnedTabs: (old: string, next: string) => {
            expect(old).toBe(owner);
            owner = next;
          },
          readApplicationPageWithPerson: (key: string) =>
            Promise.resolve(owner === key ? personPage : null),
          reclaimOwnedTabs,
        } as unknown as EmbeddedBrowser,
      );
      await expect(
        wrapped.adoptApplicationPageOwnership!("target_site", "old", "next"),
      ).resolves.toBe(!race);
      expect(reclaimOwnedTabs).not.toHaveBeenCalled();
      expect(owner).toBe(race ? "old" : "next");
      if (!race)
        await expect(
          wrapped.readApplicationPageWithPerson!("target_site", "next"),
        ).resolves.toBe(personPage);
      else
        expect(renameApplicationPageBinding).toHaveBeenLastCalledWith(
          "target_site",
          "next",
          "old",
        );
    },
  );

  test("keeps form values out of the visible progress label", () => {
    expect(
      describeApplicationPreparationProgress(
        'fill_fields → Filled in "Phone". +1 555 0100 from your profile',
      ),
    ).toBe("Filling in form fields");
    expect(
      describeApplicationPreparationProgress('type → Filled in "Full name"'),
    ).toBe("Filling a text field");
  });

  test("opens the browser for passive viewing without taking global control", async () => {
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    });
    const command = vi.fn().mockResolvedValue(undefined);
    const takeControl = vi.fn().mockResolvedValue(undefined);
    const browser = {
      command,
      takeControl,
    } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(baseRuntime, browser);

    await wrapped.openSession("target_site", {
      targetUrl: "https://jobs.example.com/parked",
    });

    expect(command).toHaveBeenCalledWith({
      type: "open",
      url: "https://jobs.example.com/parked",
    });
    expect(takeControl).not.toHaveBeenCalled();
  });

  test("closes an exact parked tab without closing the shared runtime session", async () => {
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    });
    const closeSession = vi.fn<BrowserSessionRuntime["closeSession"]>(
      (source) => baseRuntime.closeSession(source),
    );
    const closeParkedTab = vi.fn();
    const browser = { closeParkedTab } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(
      { ...baseRuntime, closeSession },
      browser,
    );

    await wrapped.closeParkedTab?.("target_site", {
      tabId: "tab_second_handoff",
      url: "https://jobs.example.com/verify",
      title: "Verify",
    });

    expect(closeParkedTab).toHaveBeenCalledWith("tab_second_handoff");
    expect(closeSession).not.toHaveBeenCalled();
  });

  test("refreshes a protected parked page by tab identity before discovery", async () => {
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    });
    const result = DiscoveryRunResultSchema.parse({
      source: "target_site",
      startedAt: "2026-09-12T10:00:00.000Z",
      completedAt: "2026-09-12T10:00:01.000Z",
      querySummary: "Second source",
      warning: null,
      inventoryCompleteness: "complete",
      jobs: [],
    });
    const runAgentDiscovery = vi.fn<
      NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>
    >((_source, options) => {
      expect(options.protectedPages).toEqual([
        {
          tabId: "tab_verification",
          url: "https://jobs.example.com/challenge/continued",
          title: "Challenge continued",
        },
      ]);
      return Promise.resolve(result);
    });
    const runtime: BrowserSessionRuntime = {
      ...baseRuntime,
      runAgentDiscovery,
    };
    const browser = {
      getState: () => ({
        phase: "open",
        tabs: [
          {
            id: "tab_verification",
            url: "https://jobs.example.com/challenge/continued",
            title: "Challenge continued",
          },
        ],
      }),
      requestAttention: vi.fn(),
      runAutomation: async (
        _label: string,
        _signal: AbortSignal | undefined,
        work: (
          signal: AbortSignal,
          updateActivity: (label: string) => void,
          claimPage: () => void,
          claimedTabs: () => Promise<string[]>,
        ) => Promise<unknown>,
      ) =>
        work(
          new AbortController().signal,
          () => undefined,
          () => undefined,
          () => Promise.resolve([]),
        ),
    } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(runtime, browser);
    if (!wrapped.runAgentDiscovery) {
      throw new Error("Expected agent discovery support.");
    }

    await wrapped.runAgentDiscovery("target_site", {
      userProfile: {} as AgentDiscoveryOptions["userProfile"],
      searchPreferences: { targetRoles: [], locations: [] },
      targetJobCount: 1,
      maxSteps: 1,
      startingUrls: ["https://second.example.com/jobs"],
      protectedPages: [
        {
          tabId: "tab_verification",
          url: "https://jobs.example.com/verify",
          title: "Verify you are human",
        },
      ],
      siteLabel: "Second source",
      navigationHostnames: ["second.example.com"],
    });

    expect(runAgentDiscovery).toHaveBeenCalledOnce();
  });

  test("records the live embedded tab when discovery stops at a wall", async () => {
    const session = {
      source: "target_site" as const,
      status: "ready" as const,
      driver: "catalog_seed" as const,
      label: "Browser open",
      detail: "The saved verification tab is open.",
      lastCheckedAt: "2026-09-12T10:00:00.000Z",
    };
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [session],
      catalog: [],
    });
    const closeSession = vi.fn<BrowserSessionRuntime["closeSession"]>(
      (source) => baseRuntime.closeSession(source),
    );
    const discoveryResult = DiscoveryRunResultSchema.parse({
      source: "target_site",
      startedAt: "2026-09-12T10:00:00.000Z",
      completedAt: "2026-09-12T10:00:01.000Z",
      querySummary: "Example Jobs",
      warning: "The source stopped at a human-verification page.",
      inventoryCompleteness: "partial",
      jobs: [],
      agentMetadata: {
        accessBlockerReason: "site_protection",
        // The run reports the full address; the browser state shows tabs
        // without query or fragment.
        parkedTab: {
          tabId: null,
          url: "https://jobs.example.com/verify?next=%2Fjobs#top",
          title: null,
        },
      },
    });
    const runtime: BrowserSessionRuntime = {
      ...baseRuntime,
      closeSession,
      runAgentDiscovery: vi.fn(() => Promise.resolve(discoveryResult)),
    };
    const requestAttention = vi.fn();
    const parkTab = vi.fn();
    const browser = {
      getState: () => ({
        phase: "attention",
        activeTabId: "tab_verification",
        tabs: [
          {
            id: "tab_verification",
            url: "https://jobs.example.com/verify",
            title: "Verify you are human",
          },
        ],
      }),
      requestAttention,
      parkTab,
      runAutomation: async (
        _label: string,
        _signal: AbortSignal | undefined,
        work: (
          signal: AbortSignal,
          updateActivity: (label: string) => void,
          claimPage: () => void,
          claimedTabs: () => Promise<string[]>,
        ) => Promise<unknown>,
      ) =>
        work(
          new AbortController().signal,
          () => undefined,
          () => undefined,
          () => Promise.resolve(["tab_verification"]),
        ),
    } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(runtime, browser);
    if (!wrapped.runAgentDiscovery) {
      throw new Error("Expected agent discovery support.");
    }

    const result = await wrapped.runAgentDiscovery(
      "target_site",
      {} as AgentDiscoveryOptions,
    );
    expect(result.agentMetadata?.parkedTab).toMatchObject({
      tabId: "tab_verification",
      title: "Verify you are human",
    });

    expect(closeSession).not.toHaveBeenCalled();
    // The tab is parked for the person: its own banner, hidden from other
    // runs until the step is done.
    expect(parkTab).toHaveBeenCalledWith(
      "tab_verification",
      expect.objectContaining({
        kind: "challenge",
        title: "This page needs you: Example Jobs",
      }),
    );
    expect(requestAttention).not.toHaveBeenCalled();
  });
  test("binds the run's own tab when several sources search at once", async () => {
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    });
    const discoveryResult = DiscoveryRunResultSchema.parse({
      source: "target_site",
      startedAt: "2026-09-12T10:00:00.000Z",
      completedAt: "2026-09-12T10:00:01.000Z",
      querySummary: "Sign-in Jobs",
      warning: "This site needs a sign-in.",
      inventoryCompleteness: "partial",
      jobs: [],
      agentMetadata: {
        accessBlockerReason: "auth_required",
        parkedTab: {
          tabId: null,
          url: "https://signin.example.com/jobs/",
          title: null,
        },
      },
    });
    const runtime: BrowserSessionRuntime = {
      ...baseRuntime,
      runAgentDiscovery: vi.fn(() => Promise.resolve(discoveryResult)),
    };
    const parkTab = vi.fn();
    const browser = {
      // Another source's tab is in front; the run's own tab (claimed through
      // the automation connection) sits behind it at the parked address.
      getState: () => ({
        phase: "open",
        activeTabId: "tab_other_source",
        tabs: [
          {
            id: "tab_other_source",
            url: "https://board.example.com/jobs/",
            title: "Board",
          },
          {
            id: "tab_sign_in_run",
            url: "https://signin.example.com/jobs/",
            title: "Sign in",
          },
        ],
      }),
      requestAttention: vi.fn(),
      parkTab,
      runAutomation: async (
        _label: string,
        _signal: AbortSignal | undefined,
        work: (
          signal: AbortSignal,
          updateActivity: (label: string) => void,
          claimPage: () => void,
          claimedTabs: () => Promise<string[]>,
        ) => Promise<unknown>,
      ) =>
        work(
          new AbortController().signal,
          () => undefined,
          () => undefined,
          () => Promise.resolve(["tab_sign_in_run"]),
        ),
    } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(runtime, browser);

    const result = await wrapped.runAgentDiscovery!(
      "target_site",
      {} as AgentDiscoveryOptions,
    );

    expect(result.agentMetadata?.parkedTab).toMatchObject({
      tabId: "tab_sign_in_run",
      title: "Sign in",
    });
    expect(parkTab).toHaveBeenCalledWith(
      "tab_sign_in_run",
      expect.objectContaining({ kind: "sign_in" }),
    );
  });

  test("opens a gone parked tab again under the same id instead of failing", async () => {
    const baseRuntime = createStubBrowserSessionRuntime({
      sessions: [],
      catalog: [],
    });
    const command = vi.fn().mockResolvedValue(undefined);
    const reopenParkedTab = vi
      .fn()
      .mockReturnValue("tab_parked_before_restart");
    const browser = {
      command,
      showTab: vi.fn().mockReturnValue(false),
      reopenParkedTab,
    } as unknown as EmbeddedBrowser;
    const wrapped = withEmbeddedBrowserActivity(baseRuntime, browser);

    await wrapped.openSession("target_site", {
      targetUrl: "https://signin.example.com/jobs/",
      tabId: "tab_parked_before_restart",
      parkedFor: "sign_in",
    });

    expect(reopenParkedTab).toHaveBeenCalledWith(
      "https://signin.example.com/jobs/",
      "tab_parked_before_restart",
      expect.objectContaining({ kind: "sign_in" }),
    );
    expect(command).not.toHaveBeenCalled();
  });

  test("checks a step without a live parked tab through the only tab on its site", () => {
    const tabs = [
      { id: "tab_board", url: "http://127.0.0.1:47963/board/" },
      { id: "tab_person", url: "http://localhost:47963/authboard/" },
    ];
    const expectedOrigin = "http://localhost:47963/";
    expect(resolveSourceAccessProbeTab(tabs, { expectedOrigin })).toBe(
      "tab_person",
    );
    expect(
      resolveSourceAccessProbeTab(tabs, { expectedOrigin, tabId: "tab_gone" }),
    ).toBe("tab_person");
    expect(
      resolveSourceAccessProbeTab(
        [...tabs, { id: "tab_second", url: "http://localhost:47963/x" }],
        { expectedOrigin },
      ),
    ).toBeNull();
    expect(
      resolveSourceAccessProbeTab(
        [...tabs, { id: "tab_second", url: "http://localhost:47963/x" }],
        { expectedOrigin, tabId: "tab_second" },
      ),
    ).toBe("tab_second");
  });
});

test("a manual-send check on a held native tab needs no page read until a press", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  const pressed = { sendPressedAt: new Date().toISOString(), controls: [] };
  const read = vi.fn(() => Promise.resolve(pressed));
  const fallback = vi.fn(() => Promise.resolve(null));
  const evidence = vi.fn(() => false);
  const wrapped = withEmbeddedBrowserActivity(
    { ...base, readApplicationPageWithPerson: fallback },
    {
      applicationPageWithPerson: (key: string) => key === "waiting",
      ownerHasSendEvidence: evidence,
      readApplicationPageWithPerson: read,
    } as unknown as EmbeddedBrowser,
  );
  const poll = () => wrapped.readApplicationPageWithPerson!(
    "target_site", "waiting", { onlyIfSendPressed: true },
  );
  expect(await poll()).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(evidence).toHaveBeenCalledWith("waiting");
  evidence.mockReturnValue(true);
  expect(await poll()).toBe(pressed);
  expect(read).toHaveBeenCalledExactlyOnceWith("waiting");
  expect(fallback).not.toHaveBeenCalled();
});

test("reads the exact native person-owned application even when CDP released its page", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  const page = {
    bodyText: "Application received",
    loading: false,
    controls: [],
  } as unknown as NonNullable<
    Awaited<
      ReturnType<
        NonNullable<BrowserSessionRuntime["readApplicationPageWithPerson"]>
      >
    >
  >;
  const readApplicationPageWithPerson = vi.fn(() => Promise.resolve(page));
  const fallback = vi.fn(() => Promise.resolve(null));
  const browser = {
    readApplicationPageWithPerson,
  } as unknown as EmbeddedBrowser;
  const wrapped = withEmbeddedBrowserActivity(
    { ...base, readApplicationPageWithPerson: fallback },
    browser,
  );
  expect(
    await wrapped.readApplicationPageWithPerson?.(
      "target_site",
      "result_waiting",
    ),
  ).toBe(page);
  expect(readApplicationPageWithPerson).toHaveBeenCalledWith("result_waiting");
  expect(fallback).not.toHaveBeenCalled();
});

test("ties the server's word on each file to the same control, and leaves an untied file unconfirmed", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  // Two nameless file inputs: id and name alone would cross them.
  const fileControl = (index: number, label: string, network?: string) => ({
    index,
    inputType: "file",
    id: "",
    name: "",
    label,
    upload: {
      described: "",
      nearby: label,
      shown: false,
      ...(network ? { network } : {}),
    },
  });
  type PageRead = NonNullable<
    Awaited<
      ReturnType<
        NonNullable<BrowserSessionRuntime["readApplicationPageWithPerson"]>
      >
    >
  >;
  const page = {
    bodyText: "Apply",
    loading: false,
    controls: [fileControl(0, "Resume"), fileControl(1, "Cover letter")],
  } as unknown as PageRead;
  const heard = {
    ...page,
    controls: [
      fileControl(0, "Resume", "rejected"),
      fileControl(1, "Cover letter", "accepted"),
    ],
  } as unknown as PageRead;
  const binding = vi.fn<
    NonNullable<BrowserSessionRuntime["readApplicationPageBinding"]>
  >(() => Promise.resolve(heard));
  const wrapped = withEmbeddedBrowserActivity(
    { ...base, readApplicationPageBinding: binding },
    {
      readApplicationPageWithPerson: vi.fn(() => Promise.resolve(page)),
    } as unknown as EmbeddedBrowser,
  );
  const networks = async () =>
    (
      await wrapped.readApplicationPageWithPerson!("target_site", "result_a")
    )?.controls.map((control) => control.upload?.network);
  expect(await networks()).toEqual(["rejected", "accepted"]);
  binding.mockRejectedValueOnce(new Error("The page is gone."));
  expect(await networks()).toEqual(["unconfirmed", "unconfirmed"]);
});

test("does not send a prepared form while its exact tab is lent for editing", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  const execute = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(() => Promise.resolve({} as never));
  const browser = {
    isApplicationPageLent: vi.fn((owner: string) => owner === "editing_result"),
    runAutomation: async (
      _label: string,
      _signal: AbortSignal | undefined,
      work: (signal: AbortSignal) => Promise<unknown>,
    ) => work(new AbortController().signal),
  } as unknown as EmbeddedBrowser;
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      executeExactlyOneFinalAction: execute,
    },
    browser,
  );
  const input = { pageBindingKey: "editing_result" } as Parameters<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >[1];
  await expect(
    wrapped.executeExactlyOneFinalAction!("target_site", input),
  ).rejects.toThrow("Wait for the turn to finish before sending");
  expect(execute).not.toHaveBeenCalled();
});

test("waiting-form page pressure blocks reclamation for unrecoverable paused or post-send verification tabs and allows recoverable ready forms", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  let registeredReclaimer:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  const hibernate = vi.fn(
    (
      _source: string,
      _owner: string,
      canDiscard: () => boolean,
    ): Promise<boolean> => Promise.resolve(canDiscard()),
  );
  const executeApplicationFlow = vi.fn(
    (
      _source: string,
      input: Parameters<BrowserSessionRuntime["executeApplicationFlow"]>[1],
    ) => {
      const key = input.applicationPageBindingKey;
      if (key === "paused_blocker") {
        return Promise.resolve({
          state: "paused",
          outcome: null,
          blocker: {
            code: "security_challenge",
            summary: "Solve challenge",
            detail: "Solve challenge",
            questionIds: [],
            sourceDebugEvidenceRefIds: [],
            url: null,
          },
        } as never);
      }
      if (key === "post_send_verify") {
        return Promise.resolve({
          state: "paused",
          outcome: null,
          blocker: null,
        } as never);
      }
      return Promise.resolve({
        state: "ready",
        outcome: null,
        blocker: null,
      } as never);
    },
  );
  const browser = {
    setPreparedFormReclaimer: vi.fn(
      (fn: (owner: string, canDiscard: () => boolean) => Promise<boolean>) => {
        registeredReclaimer = fn;
      },
    ),
    setApplicationTabsClosedHandler: vi.fn(),
    runAutomation: async (
      _label: string,
      _signal: AbortSignal | undefined,
      work: (
        signal: AbortSignal,
        update: () => void,
        claim: () => void,
        tabs: () => Promise<string[]>,
      ) => Promise<unknown>,
    ) =>
      work(new AbortController().signal, vi.fn(), vi.fn(), () =>
        Promise.resolve(["tab-1"]),
      ),
    setApplicationTabLabel: vi.fn(),
    markFinishedTabs: vi.fn(),
    markPreparedForm: vi.fn(() => true),
    requestAttention: vi.fn(),
  } as unknown as EmbeddedBrowser;
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      executeApplicationFlow,
      hibernateApplicationPageBinding: hibernate,
    },
    browser,
  );
  const commonJob = {
    title: "Engineer",
    company: "Acme",
    location: "Remote",
  };
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "paused_blocker",
    job: commonJob,
    restorableByRefill: true,
    canReclaimWaitingPage: () => false,
  } as never);
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "post_send_verify",
    job: commonJob,
    restorableByRefill: true,
    canReclaimWaitingPage: () => false,
  } as never);
  let readyStillClean = true;
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "ready_recoverable",
    job: commonJob,
    restorableByRefill: true,
    canReclaimWaitingPage: () => readyStillClean,
  } as never);

  expect(registeredReclaimer).not.toBeNull();
  expect(await registeredReclaimer!("paused_blocker", () => true)).toBe(false);
  expect(await registeredReclaimer!("post_send_verify", () => true)).toBe(
    false,
  );
  expect(hibernate).not.toHaveBeenCalled();

  // Recoverable inactive ready page reclaims cleanly under pressure.
  expect(await registeredReclaimer!("ready_recoverable", () => true)).toBe(
    true,
  );
  expect(hibernate).toHaveBeenCalledTimes(1);

  // If the same ready page later enters an uncertain/post-send state, live check blocks reclamation.
  readyStillClean = false;
  expect(await registeredReclaimer!("ready_recoverable", () => true)).toBe(
    false,
  );
  expect(hibernate).toHaveBeenCalledTimes(1);
});

test("prepared-form reclaimer rechecks live ownership/check changes mid-flight and focusApplicationPageBinding registers cold-reopened sources", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  let registeredReclaimer:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  let midFlightHook: (() => Promise<void> | void) | null = null;
  const hibernate = vi.fn(
    async (
      _source: string,
      _owner: string,
      canDiscard: () => boolean,
    ): Promise<boolean> => {
      await midFlightHook?.();
      return canDiscard();
    },
  );
  const ownedTabs = new Map<string, string[]>();
  const browser = {
    setPreparedFormReclaimer: vi.fn(
      (fn: (owner: string, canDiscard: () => boolean) => Promise<boolean>) => {
        registeredReclaimer = fn;
      },
    ),
    setApplicationTabsClosedHandler: vi.fn(),
    getApplicationTabIds: vi.fn((key: string) => ownedTabs.get(key) ?? []),
    showTab: vi.fn(() => true),
    focusRetainedApplicationPage: vi.fn(() => true),
    releaseOwnedTabs: vi.fn((key: string) => {
      ownedTabs.delete(key);
    }),
    runAutomation: async (
      _label: string,
      _signal: AbortSignal | undefined,
      work: (
        signal: AbortSignal,
        update: () => void,
        claim: () => void,
        tabs: () => Promise<string[]>,
      ) => Promise<unknown>,
    ) =>
      work(new AbortController().signal, vi.fn(), vi.fn(), () =>
        Promise.resolve(["tab-1"]),
      ),
    setApplicationTabLabel: vi.fn(),
    markFinishedTabs: vi.fn(),
    markPreparedForm: vi.fn(() => true),
    requestAttention: vi.fn(),
  } as unknown as EmbeddedBrowser;
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      executeApplicationFlow: vi.fn(() =>
        Promise.resolve({
          state: "ready",
          outcome: null,
          blocker: null,
        } as never),
      ),
      focusApplicationPageBinding: vi.fn((_source, key: string) => {
        ownedTabs.set(key, [`tab-${key}`]);
        return Promise.resolve(true);
      }),
      hibernateApplicationPageBinding: hibernate,
    },
    browser,
  );

  // Cold-reopen via focusApplicationPageBinding must register its source for later reclamation.
  expect(
    await wrapped.focusApplicationPageBinding!("target_site", "cold_reopened"),
  ).toBe(true);
  expect(await registeredReclaimer!("cold_reopened", () => true)).toBe(true);

  // If a newer executeApplicationFlow updates the reclaim check mid-flight to false, canDiscard must observe it.
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "race_owner",
    job: { title: "Eng", company: "Acme", location: "Remote" },
    restorableByRefill: true,
    canReclaimWaitingPage: () => true,
  } as never);
  midFlightHook = async () => {
    await wrapped.executeApplicationFlow("target_site", {
      applicationPageBindingKey: "race_owner",
      job: { title: "Eng", company: "Acme", location: "Remote" },
      restorableByRefill: true,
      canReclaimWaitingPage: () => false,
    } as never);
  };
  expect(await registeredReclaimer!("race_owner", () => true)).toBe(false);
});

test("handApplicationPageToPerson preserves a person-held native tab without CDP reattach and persists edits, clears unsupported/sent snapshots, and serializes overlapping syncs", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  let persister: ((owner: string) => Promise<void>) | null = null;
  let held = true;
  let sent = false;
  const runtimeHandToPerson = vi.fn(() =>
    Promise.reject(
      new Error("The exact prepared application page is no longer open."),
    ),
  );
  const noteApplicationPageWithPerson = vi.fn();
  const persistNativePreparedForm = vi.fn<
    NonNullable<BrowserSessionRuntime["persistNativePreparedForm"]>
  >(() => Promise.resolve());
  const ensureApplicationPageOpenForPerson = vi.fn(() => Promise.resolve(true));

  const rawCapture = (coverLetter: string) => ({
    url: "https://jobs.example.test/apply/4",
    structure: JSON.stringify({ shape: [], hidden: [], title: "Apply", steps: [] }),
    fields: [
      {
        type: "textarea",
        value: coverLetter,
        checked: false,
        selected: [],
        files: [],
        disabled: false,
        readOnly: false,
      },
    ],
  });

  let releaseFirstCapture: (() => void) | null = null;
  let captureCount = 0;
  const captureNativePreparedForm = vi.fn(async () => {
    captureCount += 1;
    if (captureCount === 1) {
      return {
        status: "captured" as const,
        value: rawCapture("WaitingPersonEditBeforeEviction42"),
      };
    }
    if (captureCount === 2) {
      await new Promise<void>((resolve) => {
        releaseFirstCapture = resolve;
      });
      return {
        status: "captured" as const,
        value: rawCapture("FirstDraft"),
      };
    }
    if (captureCount === 3) {
      return {
        status: "captured" as const,
        value: rawCapture("LatestDraft"),
      };
    }
    if (captureCount === 4) {
      return { status: "unsupported" as const };
    }
    return { status: "unavailable" as const };
  });

  const wrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      handApplicationPageToPerson: runtimeHandToPerson,
      noteApplicationPageWithPerson,
      persistNativePreparedForm,
    },
    {
      setPreparedFormPersister: (fn: (owner: string) => Promise<void>) => {
        persister = fn;
      },
      getApplicationTabIds: (key: string) =>
        key === "application_4_attempt_1" && held ? ["tab-4"] : [],
      isApplicationPageHeldByPerson: (key: string) =>
        key === "application_4_attempt_1" && held,
      ensureApplicationPageOpenForPerson,
      ownerHasSendEvidence: () => sent,
      captureNativePreparedForm,
    } as unknown as EmbeddedBrowser,
  );

  // Second Open on a person-held tab succeeds natively and persists the edit.
  await expect(
    wrapped.handApplicationPageToPerson!(
      "target_site",
      "application_4_attempt_1",
    ),
  ).resolves.toBeUndefined();
  expect(runtimeHandToPerson).not.toHaveBeenCalled();
  expect(ensureApplicationPageOpenForPerson).toHaveBeenCalledWith(
    "application_4_attempt_1",
  );
  expect(noteApplicationPageWithPerson).toHaveBeenCalledWith(
    "target_site",
    "application_4_attempt_1",
  );
  expect(persistNativePreparedForm).toHaveBeenCalledTimes(1);
  expect(persistNativePreparedForm.mock.calls[0]?.[2]).toMatchObject({
    status: "captured",
    snapshot: {
      url: "https://jobs.example.test/apply/4",
      fields: [{ value: "WaitingPersonEditBeforeEviction42" }],
    },
  });

  // Overlapping syncs coalesce and always persist the latest DOM state last.
  const firstSync = persister!("application_4_attempt_1");
  const secondSync = persister!("application_4_attempt_1");
  releaseFirstCapture!();
  await Promise.all([firstSync, secondSync]);
  expect(persistNativePreparedForm).toHaveBeenCalledTimes(3);
  expect(persistNativePreparedForm.mock.calls[1]?.[2]).toMatchObject({
    status: "captured",
    snapshot: { fields: [{ value: "FirstDraft" }] },
  });
  expect(persistNativePreparedForm.mock.calls[2]?.[2]).toMatchObject({
    status: "captured",
    snapshot: { fields: [{ value: "LatestDraft" }] },
  });

  // Unsupported page clears stale snapshot; unavailable read leaves snapshot untouched.
  await persister!("application_4_attempt_1");
  expect(persistNativePreparedForm).toHaveBeenCalledTimes(4);
  expect(persistNativePreparedForm.mock.calls[3]?.[2]).toEqual({
    status: "unsupported",
  });
  await persister!("application_4_attempt_1");
  expect(persistNativePreparedForm).toHaveBeenCalledTimes(4);

  // Send evidence clears snapshot and prevents further capture.
  sent = true;
  await persister!("application_4_attempt_1");
  expect(persistNativePreparedForm).toHaveBeenCalledTimes(5);
  expect(persistNativePreparedForm.mock.calls[4]?.[2]).toEqual({
    status: "sent",
  });

  // Missing tab falls through to runtime and throws.
  held = false;
  await expect(
    wrapped.handApplicationPageToPerson!(
      "target_site",
      "application_4_attempt_1",
    ),
  ).rejects.toThrow("The exact prepared application page is no longer open.");

  // Mid-handoff detach race: native input detaches CDP during runtime.handApplicationPageToPerson.
  let detachedMidCall = false;
  const raceNote = vi.fn();
  const racePersist = vi.fn(() => Promise.resolve());
  const raceWrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      handApplicationPageToPerson: vi.fn(() => {
        detachedMidCall = true;
        return Promise.reject(
          new Error("The prepared application page was closed."),
        );
      }),
      noteApplicationPageWithPerson: raceNote,
      persistNativePreparedForm: racePersist,
    },
    {
      setPreparedFormPersister: vi.fn(),
      getApplicationTabIds: () => ["tab-race"],
      isApplicationPageHeldByPerson: () => detachedMidCall,
      ensureApplicationPageOpenForPerson: vi.fn(() => Promise.resolve(true)),
      ownerHasSendEvidence: () => false,
      captureNativePreparedForm: vi.fn(() =>
        Promise.resolve({
          status: "captured" as const,
          value: rawCapture("DetachedMidHandoff"),
        }),
      ),
    } as unknown as EmbeddedBrowser,
  );
  await expect(
    raceWrapped.handApplicationPageToPerson!("target_site", "race_4"),
  ).resolves.toBeUndefined();
  expect(raceNote).toHaveBeenCalledWith("target_site", "race_4");
  expect(racePersist).toHaveBeenCalledWith(
    "target_site",
    "race_4",
    expect.objectContaining({
      status: "captured",
      snapshot: expect.objectContaining({
        fields: [
          expect.objectContaining({ value: "DetachedMidHandoff" }) as unknown,
        ],
      }) as unknown,
    }),
  );
});

test("reopenApplicationPage displays the exact restored native binding before reporting open and fails closed if display fails", async () => {
  const base = createStubBrowserSessionRuntime({ sessions: [], catalog: [] });
  const ownedTabs = new Map<string, string[]>();
  let allowShow = true;
  const shownTabs: string[] = [];
  const events: string[] = [];
  const releaseOwnedTabs = vi.fn((key: string) => {
    ownedTabs.delete(key);
  });
  const forgetClosedApplicationPage = vi.fn(() => true);
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...base,
      forgetClosedApplicationPage,
      getApplicationPageState: vi.fn((_source, key: string) =>
        Promise.resolve({
          resultId: key,
          state: "reopenable" as const,
          reason: null,
        }),
      ),
      reopenApplicationPage: vi.fn<
        NonNullable<BrowserSessionRuntime["reopenApplicationPage"]>
      >((_source, key, onProgress) => {
        onProgress?.({ resultId: key, phase: "refilling" });
        events.push("refilled");
        ownedTabs.set(key, [`tab-${key}`]);
        onProgress?.({ resultId: key, phase: "ready" });
        return Promise.resolve({
          resultId: key,
          state: "open" as const,
          reason: null,
        });
      }),
    },
    {
      setApplicationTabsClosedHandler: vi.fn(),
      getApplicationTabIds: (key: string) => ownedTabs.get(key) ?? [],
      showTab: vi.fn((tabId: string) => {
        events.push(`show:${tabId}`);
        if (!allowShow) return false;
        shownTabs.push(tabId);
        return true;
      }),
      focusRetainedApplicationPage: vi.fn(() => false),
      releaseOwnedTabs,
    } as unknown as EmbeddedBrowser,
  );

  // Success path: restores, shows the exact native binding, then emits ready.
  const progressEvents: string[] = [];
  const opened = await wrapped.reopenApplicationPage!(
    "target_site",
    "cold_8",
    (progress) => {
      events.push(`progress:${progress.phase}`);
      progressEvents.push(progress.phase);
    },
  );
  expect(opened).toEqual({ resultId: "cold_8", state: "open", reason: null });
  expect(shownTabs).toEqual(["tab-cold_8"]);
  expect(events).toEqual([
    "progress:refilling",
    "refilled",
    "show:tab-cold_8",
    "progress:ready",
  ]);

  // Failure path: if showBoundPage fails, never report open or ready; keep snapshot reopenable.
  ownedTabs.clear();
  allowShow = false;
  progressEvents.length = 0;
  const failed = await wrapped.reopenApplicationPage!(
    "target_site",
    "cold_9",
    (progress) => progressEvents.push(progress.phase),
  );
  expect(failed).toEqual({
    resultId: "cold_9",
    state: "reopenable",
    reason: "reopen_failed",
  });
  expect(progressEvents).toEqual(["refilling", "failed"]);
  expect(forgetClosedApplicationPage).toHaveBeenCalledWith(
    "target_site",
    "cold_9",
  );
  expect(releaseOwnedTabs).toHaveBeenCalledWith("cold_9");
});

test("question-only missing_candidate_answer pauses remain reclaimable while live site blockers stay protected", async () => {
  let registeredReclaimer:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  const hibernate = vi.fn(
    (_source: string, _owner: string, canDiscard: () => boolean) =>
      Promise.resolve(canDiscard()),
  );
  const executeApplicationFlow = vi
    .fn()
    .mockResolvedValueOnce({
      state: "paused",
      outcome: null,
      blocker: {
        code: "missing_candidate_answer",
        summary: "Need salary expectation",
        detail: "Need salary expectation",
        questionIds: ["q1"],
        sourceDebugEvidenceRefIds: [],
        url: "https://jobs.ashbyhq.com/example/apply",
      },
      questions: [],
      checkpoints: [],
      replay: { lastUrl: null, steps: [] },
      submittedAt: null,
      summary: "Paused for salary question",
      detail: "Paused for salary question",
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
      executionTimings: [],
    })
    .mockResolvedValueOnce({
      state: "paused",
      outcome: null,
      blocker: {
        code: "requires_manual_review",
        summary: "Solve hCaptcha",
        detail: "Solve hCaptcha",
        questionIds: [],
        sourceDebugEvidenceRefIds: [],
        url: "https://jobs.lever.co/example/apply",
      },
      questions: [],
      checkpoints: [],
      replay: { lastUrl: null, steps: [] },
      submittedAt: null,
      summary: "Paused for CAPTCHA",
      detail: "Paused for CAPTCHA",
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
      executionTimings: [],
    });

  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      executeApplicationFlow: executeApplicationFlow as never,
      hibernateApplicationPageBinding: hibernate as never,
    },
    {
      setApplicationTabsClosedHandler: vi.fn(),
      setPreparedFormReclaimer: vi.fn(
        (fn: (owner: string, canDiscard: () => boolean) => Promise<boolean>) => {
          registeredReclaimer = fn;
        },
      ),
      runAutomation: vi.fn(
        async (
          _label: string,
          _signal: AbortSignal | undefined,
          work: (
            signal: AbortSignal,
            updateActivity: (label: string) => void,
            claimPage: (page: unknown) => void,
            claimedTabs: () => Promise<string[]>,
          ) => Promise<unknown>,
        ) =>
          await work(
            new AbortController().signal,
            vi.fn(),
            vi.fn(),
            () => Promise.resolve(["tab-1"]),
          ),
      ),
      setApplicationTabLabel: vi.fn(),
      markFinishedTabs: vi.fn(),
      markPreparedForm: vi.fn(() => true),
      requestAttention: vi.fn(),
      getState: () => ({ phase: "ready", tabs: [] }),
    } as unknown as EmbeddedBrowser,
  );

  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "app_question_pause",
    restorableByRefill: true,
    job: { title: "Engineer", company: "WeTravel", location: "Remote" },
  } as never);
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "app_captcha_pause",
    restorableByRefill: true,
    job: { title: "Architect", company: "Crosslake", location: "Remote" },
  } as never);

  expect(registeredReclaimer).not.toBeNull();
  expect(
    await registeredReclaimer!("app_question_pause", () => true),
  ).toBe(true);
  expect(
    await registeredReclaimer!("app_captcha_pause", () => true),
  ).toBe(false);
  expect(hibernate).toHaveBeenCalledTimes(1);
  expect(hibernate).toHaveBeenCalledWith(
    "target_site",
    "app_question_pause",
    expect.any(Function),
  );
});

test("an eligibility-only pause stays reclaimable and only a waiting page raises the needs-a-human banner", async () => {
  let registeredReclaimer:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  const hibernate = vi.fn(
    (_source: string, _owner: string, canDiscard: () => boolean) =>
      Promise.resolve(canDiscard()),
  );
  const base = {
    outcome: null,
    questions: [],
    checkpoints: [],
    replay: { lastUrl: null, steps: [] },
    submittedAt: null,
    visualEvidence: [],
    visualObservationSets: [],
    visualCheckpoints: [],
    executionTimings: [],
  };
  const manualReview = {
    code: "requires_manual_review",
    summary: "Job Finder could not finish this application.",
    detail: "The model call dropped.",
    questionIds: [],
    sourceDebugEvidenceRefIds: [],
    url: null,
  };
  const executeApplicationFlow = vi
    .fn()
    // Live Batch 2 (#718): paused only for the eligibility choice card.
    .mockResolvedValueOnce({
      ...base,
      state: "paused",
      blocker: null,
      summary: "Confirm applying despite eligibility requirement",
      detail: "Requires Swedish work authorization.",
    })
    // A failed run is ours to retry; its tab is closing.
    .mockResolvedValueOnce({
      ...base,
      state: "failed",
      blocker: manualReview,
      summary: "Job Finder could not finish this application",
      detail: "The model call dropped.",
    })
    // A real on-page step still asks for the person.
    .mockResolvedValueOnce({
      ...base,
      state: "paused",
      blocker: { ...manualReview, summary: "Solve the hCaptcha" },
      summary: "Paused for CAPTCHA",
      detail: "Paused for CAPTCHA",
    });
  const requestAttention = vi.fn();
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      executeApplicationFlow: executeApplicationFlow as never,
      hibernateApplicationPageBinding: hibernate as never,
    },
    {
      setApplicationTabsClosedHandler: vi.fn(),
      setPreparedFormReclaimer: vi.fn(
        (fn: (owner: string, canDiscard: () => boolean) => Promise<boolean>) => {
          registeredReclaimer = fn;
        },
      ),
      runAutomation: vi.fn(
        async (
          _label: string,
          _signal: AbortSignal | undefined,
          work: (
            signal: AbortSignal,
            updateActivity: (label: string) => void,
            claimPage: (page: unknown) => void,
            claimedTabs: () => Promise<string[]>,
          ) => Promise<unknown>,
        ) =>
          await work(
            new AbortController().signal,
            vi.fn(),
            vi.fn(),
            () => Promise.resolve(["tab-1"]),
          ),
      ),
      setApplicationTabLabel: vi.fn(),
      markFinishedTabs: vi.fn(),
      markPreparedForm: vi.fn(() => true),
      requestAttention,
      getState: () => ({ phase: "ready", tabs: [] }),
    } as unknown as EmbeddedBrowser,
  );

  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "app_eligibility_pause",
    restorableByRefill: true,
    job: { title: "Engineer", company: "Viking", location: "Stockholm" },
  } as never);
  expect(requestAttention).not.toHaveBeenCalled();
  expect(registeredReclaimer).not.toBeNull();
  expect(
    await registeredReclaimer!("app_eligibility_pause", () => true),
  ).toBe(true);

  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "app_failed",
    restorableByRefill: true,
    job: { title: "Engineer", company: "Dropped", location: "Remote" },
  } as never);
  expect(requestAttention).not.toHaveBeenCalled();

  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "app_captcha",
    restorableByRefill: true,
    job: { title: "Engineer", company: "Crosslake", location: "Remote" },
  } as never);
  expect(requestAttention).toHaveBeenCalledOnce();
  expect(requestAttention).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "challenge",
      detail: "Solve the hCaptcha",
    }),
    "tab-1",
  );
});

test("flagResult targets retainedApplicationTab for userActionKind captcha and skips browser_blocked own_browser handoffs", async () => {
  const base = {
    outcome: null,
    questions: [],
    checkpoints: [],
    replay: { lastUrl: null, steps: [] },
    submittedAt: null,
    visualEvidence: [],
    visualObservationSets: [],
    visualCheckpoints: [],
    executionTimings: [],
  };
  const executeApplicationFlow = vi
    .fn()
    .mockResolvedValueOnce({
      ...base,
      state: "paused",
      blocker: {
        code: "requires_manual_review",
        userActionKind: "captcha",
        summary: "",
        detail: "Finish the hCaptcha on the open form.",
        questionIds: [],
        sourceDebugEvidenceRefIds: [],
        url: "https://imnoo.recruitee.com/c/new",
      },
      summary: "Paused for CAPTCHA",
      detail: "Finish the hCaptcha on the open form.",
    })
    .mockResolvedValueOnce({
      ...base,
      state: "paused",
      blocker: {
        code: "browser_blocked",
        userActionKind: null,
        summary: "SmartRecruiters blocked this browser.",
        detail: "Finish in your own browser.",
        questionIds: [],
        sourceDebugEvidenceRefIds: [],
        url: "https://jobs.smartrecruiters.com/Mirantis/123",
      },
      summary: "Blocked by DataDome",
      detail: "Finish in your own browser.",
    });
  const requestAttention = vi.fn();
  const retainedApplicationTab = vi.fn(() => "primary-form-tab");
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      executeApplicationFlow: executeApplicationFlow as never,
    },
    {
      setApplicationTabsClosedHandler: vi.fn(),
      runAutomation: vi.fn(
        async (
          _label: string,
          _signal: AbortSignal | undefined,
          work: (
            signal: AbortSignal,
            updateActivity: (label: string) => void,
            claimPage: (page: unknown) => void,
            claimedTabs: () => Promise<string[]>,
          ) => Promise<unknown>,
        ) =>
          await work(
            new AbortController().signal,
            vi.fn(),
            vi.fn(),
            () => Promise.resolve(["primary-form-tab", "aux-blank-tab"]),
          ),
      ),
      setApplicationTabLabel: vi.fn(),
      markFinishedTabs: vi.fn(),
      markPreparedForm: vi.fn(() => true),
      retainedApplicationTab,
      requestAttention,
      getState: () => ({ phase: "ready", tabs: [] }),
    } as unknown as EmbeddedBrowser,
  );

  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "application_741_attempt_1",
    restorableByRefill: false,
    job: { title: "ML Engineer", company: "Imnoo AG", location: "Zurich" },
  } as never);
  expect(retainedApplicationTab).toHaveBeenCalledWith("application_741_attempt_1");
  expect(requestAttention).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: "challenge",
      detail: "Finish the hCaptcha on the open form.",
    }),
    "primary-form-tab",
  );

  requestAttention.mockClear();
  await wrapped.executeApplicationFlow("target_site", {
    applicationPageBindingKey: "application_740_attempt_1",
    restorableByRefill: false,
    job: { title: "K8s Engineer", company: "Mirantis", location: "Poznan" },
  } as never);
  expect(requestAttention).not.toHaveBeenCalled();
});
