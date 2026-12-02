import { createSourceDebugServiceHarness } from "./source-debug.test-support";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createAgentAiClient,
  createAgentBrowserRuntime,
  createSeed,
  createStrongSourceDebugFindingsByPhase,
} from "./profile-service.test-support";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("public provider source check fallback", () => {
  test.each([
    { status: 404, availability: "unavailable", method: "browser" },
    { status: 503, availability: "available", method: "api" },
  ])(
    "reconciles a browser replay after an API HTTP $status",
    async ({ status, availability, method }) => {
      const browserRoute = "https://example.test/careers";
      const seed = createSeed();
      seed.jobSites = [
        {
          id: "1",
          label: "Public provider fallback",
          startingUrl: "https://jobs.lever.co/fallback-board",
          enabled: true,
          adapterKind: "auto",
          customInstructions: null,
          instructionStatus: "missing",
          validatedInstructionId: null,
          draftInstructionId: null,
          lastDebugRunId: null,
          lastVerifiedAt: null,
          staleReason: null,
        },
      ];
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(null, { status }));
      const baseRuntime = createAgentBrowserRuntime(
        [
          {
            source: "target_site",
            sourceJobId: "provider_fallback_job_1",
            discoveryMethod: "catalog_seed",
            canonicalUrl: `${browserRoute}/1001`,
            producingPageUrl: browserRoute,
            title: "Senior Frontend Engineer",
            company: "Fallback Board",
            location: "Remote",
            workMode: ["remote"],
            applyPath: "external_redirect",
            easyApplyEligible: false,
            postedAt: "2026-07-31T00:00:00.000Z",
            discoveredAt: "2026-07-31T00:00:01.000Z",
            salaryText: null,
            summary: "Build accessible frontend systems.",
            description: "Build accessible frontend systems.",
            keySkills: ["React", "TypeScript"],
          },
        ],
        {
          debugFindingsByPhase: createStrongSourceDebugFindingsByPhase(),
        },
      );
      const phaseLabels: string[] = [];
      const replayStartingUrls: string[] = [];
      let openSessionCalls = 0;
      const browserRuntime: BrowserSessionRuntime = {
        ...baseRuntime,
        openSession(source, options) {
          openSessionCalls += 1;
          return baseRuntime.openSession(source, options);
        },
        runAgentDiscovery(source, options) {
          phaseLabels.push(options.siteLabel);
          if (options.taskPacket?.phase === "replay_verification") {
            replayStartingUrls.push(...options.startingUrls);
          }
          return baseRuntime.runAgentDiscovery!(source, options);
        },
      };
      const { service, repository, jobSites, seeded } =
        createSourceDebugServiceHarness({
          seed,
          browserRuntime,
          aiClient: createAgentAiClient(),
        });

      await seeded;
      const run = await service.runSourceDebug("1");

      expect(fetch.mock.calls[0]?.[0]).toBe(
        "https://api.lever.co/v0/postings/fallback-board?mode=json",
      );
      expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
      expect(openSessionCalls).toBe(1);
      expect(
        phaseLabels.some((label) => /site structure mapping/i.test(label)),
      ).toBe(true);
      expect(
        phaseLabels.some((label) => /replay verification/i.test(label)),
      ).toBe(true);
      expect(run.phases).toEqual([
        "site_structure_mapping",
        "replay_verification",
      ]);
      expect(run.state).toBe("completed");
      const artifacts = await repository.listSourceInstructionArtifacts();
      const artifact = artifacts.find(
        (entry) => entry.id === run.instructionArtifactId,
      );
      expect(artifact).toMatchObject({
        status: "validated",
        intelligence: {
          provider: { key: "lever", apiAvailability: availability },
          collection: { preferredMethod: method },
        },
      });
      expect(jobSites.get(1)).toMatchObject({
        health: "healthy",
        staleReason: null,
      });
      if (status === 404) {
        expect(
          artifact?.intelligence.collection.startingRoutes[0],
        ).toMatchObject({
          url: browserRoute,
          kind: "listing",
        });
        expect(
          artifact?.intelligence.collection.startingRoutes.map(
            (route) => route.url,
          ),
        ).not.toContain(seed.jobSites[0]!.startingUrl);
        expect(artifact?.intelligence.collection.rankedMethods).not.toContain(
          "api",
        );
        expect(replayStartingUrls[0]).toBe(browserRoute);
        expect(jobSites.get(1)?.lane).toBe("browser");
        expect(await repository.listSourceDebugEvidenceRefs()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              excerpt: "Public provider API returned HTTP 404.",
            }),
          ]),
        );
      }
    },
  );
});
