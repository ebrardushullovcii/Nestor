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

test.each(["site_protection", "auth_required", undefined] as const)(
  "search records the browser access result %s without confusing security checks with sign-ins",
  async (accessBlockerReason) => {
    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    const siteId = sites.add({
      text: "https://board.example.test/jobs",
    }).firstAddedId!;
    const securityCheck = accessBlockerReason === "site_protection";
    const reason = securityCheck
      ? "The browser remains on a bot verification page."
      : "This job board requires an account.";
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
              : "blocked_auth",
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
      expect(result?.state).toBe(securityCheck ? "failed" : "needs_you");
      expect(result?.message).toContain(reason);
      expect(sites.get(siteId)).toMatchObject({
        health: securityCheck ? "blocked" : "needs_sign_in",
        signInState: securityCheck ? "unknown" : "required",
      });
      const tasks = createApplicationStore(store).needsYou.list({
        group: "sites",
      }).rows;
      if (securityCheck) {
        expect(tasks).toEqual([]);
        expect(runner.status().search?.error).not.toContain("sign in");
      } else {
        expect(tasks).toMatchObject([
          { kind: "sign_in", source: { id: siteId } },
        ]);
      }
    } finally {
      vi.unstubAllGlobals();
      runner.suspend();
      store.close();
    }
  },
);
