import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  createFreshStartCandidateProfile,
  DiscoveryPageReadError,
  DiscoveryRunResultSchema,
  JobSearchPreferencesSchema,
  jobSiteTarget,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createJobSitesStore,
  createSearchSourcesStore,
  openJobStore,
} from "@nestor/db/job-store";
import { expect, test, vi } from "vitest";
import { createListingSearchEngine } from "./engine";
import { createJobSearchRunner } from "./runner";

test.each([
  "site_protection",
  "auth_required",
  "manual_step_required",
  undefined,
] as const)(
  "search records the browser access result %s and only creates sign-in tickets for explicit auth_required",
  async (accessBlockerReason) => {
    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    const siteId = sites.add({
      text: "https://board.example.test/jobs",
    }).firstAddedId!;
    const securityCheck = accessBlockerReason === "site_protection";
    const authRequired = accessBlockerReason === "auth_required";
    const reason = securityCheck
      ? "The browser remains on a bot verification page."
      : authRequired
        ? "This job board requires an account."
        : "Stopped early after reading 18 listings on this site.";
    const at = "2026-12-01T10:00:00.000Z";
    const runAgentDiscovery = vi.fn(() =>
      Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: at,
          completedAt: at,
          querySummary: "Synthetic blocked search",
          warning: null,
          jobs: [],
          agentMetadata: {
            incomplete: true,
            accessBlockerReason,
            phaseCompletionMode: securityCheck
              ? "blocked_site_protection"
              : authRequired
                ? "blocked_auth"
                : "blocked_manual_step",
            phaseCompletionReason: reason,
          },
        }),
      ),
    );
    const engine = createListingSearchEngine({
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: vi.fn(),
      },
      browserRuntime: {
        runAgentDiscovery,
        readRenderedPage: () => Promise.reject(new DiscoveryPageReadError(403)),
      },
    });
    if (!accessBlockerReason) {
      engine.collectSource = () =>
        Promise.resolve({
          cards: [],
          pagesRead: 0,
          complete: false,
          needsYou: true,
          notes: [reason],
        });
    }
    const runner = createJobSearchRunner({
      store,
      engine,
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
      vi.fn(() =>
        Promise.resolve(new Response("Site refusal", { status: 403 })),
      ),
    );
    try {
      const search = await runner.start({ depth: "thorough" });
      await vi.waitFor(() =>
        expect(runner.status().search?.state).toBe("failed"),
      );
      if (accessBlockerReason) expect(runAgentDiscovery).toHaveBeenCalledOnce();
      const result = createSearchSourcesStore(store).get(
        search.id,
        String(siteId),
      );
      expect(result?.state).toBe(authRequired ? "needs_you" : "failed");
      expect(result?.message).toContain(reason);
      expect(sites.get(siteId)).toMatchObject({
        health: authRequired
          ? "needs_sign_in"
          : securityCheck
            ? "blocked"
            : "failed",
        signInState: authRequired ? "required" : "unknown",
      });
      const tasks = createApplicationStore(store).needsYou.list({
        group: "sites",
      }).rows;
      if (authRequired) {
        expect(tasks).toMatchObject([
          { kind: "sign_in", source: { id: siteId } },
        ]);
      } else {
        expect(tasks).toEqual([]);
        expect(runner.status().search?.error).not.toContain("sign in");
      }
    } finally {
      vi.unstubAllGlobals();
      runner.suspend();
      store.close();
    }
  },
);

test("parked interactive site_protection yields a per-source captcha ticket with blocked health, honest error, and clears on successful retry", async () => {
  const store = openJobStore(":memory:");
  const sites = createJobSitesStore(store);
  const siteId = sites.add({
    text: "https://protected.example.test/jobs",
  }).firstAddedId!;
  const reason = "Cloudflare verification remained open after a real attempt.";
  const at = "2026-12-16T10:00:00.000Z";
  const onSourceAccessRequested = vi.fn();
  const finishFirstCheck = vi.fn();
  const finishRetryCheck = vi.fn();
  const onSourceCheck = vi
    .fn()
    .mockReturnValueOnce(finishFirstCheck)
    .mockReturnValueOnce(finishRetryCheck);

  const runAgentDiscovery = vi
    .fn()
    .mockResolvedValueOnce(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: at,
        completedAt: at,
        querySummary: "Parked site protection",
        warning: null,
        jobs: [],
        agentMetadata: {
          incomplete: true,
          accessBlockerReason: "site_protection",
          phaseCompletionMode: "blocked_site_protection",
          phaseCompletionReason: reason,
          parkedTab: {
            tabId: "tab-cf-1",
            url: "https://protected.example.test/jobs",
            title: "Just a moment...",
          },
        },
      }),
    )
    .mockResolvedValueOnce(
      DiscoveryRunResultSchema.parse({
        source: "target_site",
        startedAt: at,
        completedAt: at,
        querySummary: "Readable after verification",
        warning: null,
        jobs: [],
        agentMetadata: {
          incomplete: false,
          phaseCompletionMode: "structured_finish",
          phaseCompletionReason: "Read all open listings.",
          pagesCovered: 1,
        },
      }),
    );

  const engine = createListingSearchEngine({
    aiClient: {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools: vi.fn(),
    },
    browserRuntime: {
      runAgentDiscovery,
      readRenderedPage: () => Promise.reject(new DiscoveryPageReadError(403)),
    },
  });
  const runner = createJobSearchRunner({
    store,
    engine,
    onSourceAccessRequested,
    onSourceCheck,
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
    vi.fn(() => Promise.resolve(new Response("Site refusal", { status: 403 }))),
  );
  try {
    const search = await runner.start({ depth: "thorough" });
    await vi.waitFor(() =>
      expect(runner.status().search?.state).toBe("failed"),
    );
    const result = createSearchSourcesStore(store).get(
      search.id,
      String(siteId),
    );
    expect(result?.state).toBe("needs_you");
    expect(result?.message).toContain(reason);
    expect(sites.get(siteId)).toMatchObject({
      health: "blocked",
      signInState: "unknown",
    });

    const inbox = createApplicationStore(store).needsYou;
    const tasks = inbox.list({ group: "sites" }).rows;
    expect(tasks).toMatchObject([
      { kind: "captcha", source: { id: siteId } },
    ]);
    expect(inbox.counts()).toMatchObject({
      sign_in: 0,
      captcha: 1,
    });
    expect(onSourceAccessRequested).toHaveBeenCalledOnce();
    expect(onSourceAccessRequested.mock.calls[0]?.[0]).toBe(siteId);
    expect(onSourceAccessRequested.mock.calls[0]?.[1]).toBe(tasks[0]!.id);
    expect(onSourceAccessRequested.mock.calls[0]?.[3]).toBe(
      "https://protected.example.test/jobs",
    );
    expect(finishFirstCheck).toHaveBeenCalledExactlyOnceWith("sign_in");
    expect(runner.status().search?.error).toContain("verification");
    expect(runner.status().search?.error).not.toContain("sign-in");
    expect(runner.status().search?.error).not.toContain("sign in");

    // Retrying the source after the user passes verification clears the captcha ticket
    // and sets healthy without falsely marking signInState as signed_in.
    await runner.retrySource(siteId);
    await vi.waitFor(() =>
      expect(runner.status().search?.state).toBe("done"),
    );
    expect(inbox.list({ group: "sites" }).rows).toEqual([]);
    expect(inbox.counts()).toMatchObject({ sign_in: 0, captcha: 0 });
    expect(sites.get(siteId)).toMatchObject({
      health: "healthy",
      signInState: "not_required",
    });
    expect(finishRetryCheck).toHaveBeenCalledExactlyOnceWith("resolved");
  } finally {
    vi.unstubAllGlobals();
    runner.suspend();
    store.close();
  }
});
