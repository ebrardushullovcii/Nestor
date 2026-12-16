import { expect, test, vi } from "vitest";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  createFreshStartCandidateProfile,
  DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
  DiscoveryPageReadError,
  DiscoveryRunResultSchema,
  JobSearchPreferencesSchema,
  jobSiteTarget,
} from "@nestor/contracts";
import {
  createCatalogBrowserSessionRuntime,
  createDualHostBrowserRuntime,
} from "@nestor/browser-runtime";
import { createApplicationStore } from "@nestor/db/applications";
import { createJobSitesStore, openJobStore } from "@nestor/db/job-store";
import {
  createListingSearchEngine,
  createJobSearchRunner,
} from "./search-engine";
import { createSourceHandoffs } from "./source-handoffs";

test.each(["always_external", "auto_switch_on_issue"] as const)(
  "Find Jobs keeps interactive Search and its verification task in Chrome after a rejected page in %s",
  async (mode) => {
    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    const url = "https://example.test/board";
    const siteId = sites.add({ text: url }).firstAddedId!;
    const applications = createApplicationStore(store);
    const browser = {
      reopenParkedTab: vi.fn(),
      sourceHandoffTab: () => null,
      requestAttention: vi.fn(),
      noteSourceAccess: vi.fn(),
      isTabParked: () => false,
      closeParkedTab: vi.fn(),
    };
    const handoffs = createSourceHandoffs({
      browser,
      task: (id) => applications.needsYou.details(id)?.task ?? null,
    });
    const denied = () => Promise.reject(new DiscoveryPageReadError(403, url));
    const builtIn = {
      ...createCatalogBrowserSessionRuntime({ sessions: [], catalog: [] }),
      readRenderedPage: vi.fn(denied),
      runAgentDiscovery: vi.fn(() =>
        Promise.reject(new Error("Wrong browser")),
      ),
    };
    const time = new Date().toISOString();
    const focus = vi.fn().mockResolvedValue(true);
    const release = vi.fn().mockResolvedValue(undefined);
    const onContinue = vi.fn();
    const companion = {
      ...createCatalogBrowserSessionRuntime({ sessions: [], catalog: [] }),
      getPinnedState: () => ({
        pinnedBrowserId: "selected",
        connected: true,
        profileLabel: "Profile",
        browserName: "Chrome",
      }),
      readRenderedPage: vi.fn(denied),
      discoveryTabs: {
        has: (id: string) => id === "chrome-tab",
        focus,
        release,
        onContinue,
      },
      runAgentDiscovery: vi.fn(() =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: time,
            completedAt: time,
            querySummary: "Find Jobs",
            warning: null,
            jobs: [],
            agentMetadata: {
              incomplete: true,
              accessBlockerReason: "site_protection",
              phaseCompletionMode: "blocked_site_protection",
              phaseCompletionReason:
                "Tried the page. Verification still needs you.",
              parkedTab: { tabId: "chrome-tab", url, title: "Example" },
            },
          }),
        ),
      ),
    };
    const runtime = createDualHostBrowserRuntime({
      builtIn,
      companion,
      getPreference: () => ({
        ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
        mode,
        pinnedBrowserId: "selected",
      }),
    });
    const retry = vi.fn().mockResolvedValue(undefined);
    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: vi.fn(),
      },
      browserRuntime: handoffs.forSearch(runtime, retry),
    });
    const runner = createJobSearchRunner({
      store,
      engine,
      onSourceCheck: handoffs.onSourceCheck,
      onSourceAccessRequested: handoffs.onSourceAccessRequested,
      readContext: () =>
        Promise.resolve({
          profile: createFreshStartCandidateProfile(),
          searchPreferences: JobSearchPreferencesSchema.parse({
            minimumSalaryUsd: null,
            approvalMode: "review_before_submit",
            tailoringMode: "balanced",
          }),
          sources: [jobSiteTarget(sites.get(siteId)!)],
          sourceInstructionArtifacts: [],
          browserPermissions: {
            signIn: true,
            googleSignIn: true,
            createAccounts: true,
            solveCaptchas: true,
          },
        }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("Refused", { status: 403 }))),
    );
    try {
      await runner.start({ depth: "thorough" });
      await vi.waitFor(() =>
        expect(runner.status().search?.state).toBe("failed"),
      );
      expect(companion.readRenderedPage).toHaveBeenCalled();
      expect(builtIn.readRenderedPage).toHaveBeenCalledTimes(
        mode === "always_external" ? 0 : 1,
      );
      expect(builtIn.runAgentDiscovery).not.toHaveBeenCalled();
      expect(companion.runAgentDiscovery).toHaveBeenCalledOnce();
      const tasks = applications.needsYou.list({ group: "sites" }).rows;
      expect(tasks).toMatchObject([
        { kind: "captcha", source: { id: siteId } },
      ]);
      expect(await handoffs.open(tasks[0]!)).toBe(true);
      expect(focus).toHaveBeenCalledExactlyOnceWith("chrome-tab");
      expect(browser.reopenParkedTab).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      const resume = onContinue.mock.calls[0]![1] as () => Promise<void>;
      await resume();
      expect(retry).toHaveBeenCalledExactlyOnceWith(siteId);
    } finally {
      vi.unstubAllGlobals();
      runner.suspend();
      await runtime.close();
      store.close();
    }
  },
);
