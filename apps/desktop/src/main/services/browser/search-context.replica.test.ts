import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { expect, test } from "vitest";
import { CandidateProfileSchema, JobPostingSchema } from "@nestor/contracts";
import { createApplyPageHands, runJobSearchAgent } from "@nestor/browser-agent";
import { createPlaywrightApplyPageMechanics } from "@nestor/browser-runtime";

/**
 * A whole-board read on the local Longboard replica with a scripted model:
 * every public listing is collected and the request prefix stays unchanged
 * while the superseded page views fit below the folding threshold.
 */
test("a long board is collected whole with append-only requests below the folding threshold", async () => {
  const server = spawn(
    process.execPath,
    [
      resolve(
        import.meta.dirname,
        "../../../../test-fixtures/job-sites/serve.mjs",
      ),
    ],
    {
      env: { ...process.env, PORT: "0" },
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const browser = await chromium.launch({ headless: true });
  try {
    let output = "";
    const base = await new Promise<string>((done, fail) => {
      const timer = setTimeout(
        () => fail(new Error("Fixture did not start")),
        10_000,
      );
      server.stderr?.on("data", (data: Buffer) => {
        output += data.toString();
        const url = output.match(/http:\/\/127\.0\.0\.1:\d+\//u)?.[0];
        if (url) {
          clearTimeout(timer);
          done(url);
        }
      });
    });
    const start = `${base}longboard/jobs`;
    const page = await browser.newPage();
    await page.goto(start);
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const requests: unknown[][] = [];
    let turn = 0;
    let readThisPage = false;
    const result = await runJobSearchAgent({
      page,
      hands,
      config: {
        source: "target_site",
        maxSteps: 1,
        targetJobCount: 100,
        userProfile: CandidateProfileSchema.parse({
          id: "replica",
          yearsExperience: 3,
          baseResume: {
            id: "replica-resume",
            fileName: "synthetic.txt",
            uploadedAt: "2026-11-01T00:00:00.000Z",
            textContent: "Synthetic software engineering experience.",
            extractionStatus: "ready",
          },
        }),
        searchPreferences: {
          targetRoles: ["Software Engineer"],
          locations: ["Europe"],
        },
        startingUrls: [start],
        navigationPolicy: {
          allowedHostnames: ["127.0.0.1"],
          allowSubdomains: true,
        },
        promptContext: { siteLabel: "Longboard replica" },
      },
      llmClient: {
        chatWithTools: async (messages) => {
          requests.push(messages);
          const call = (name: string, args: object) => ({
            appendOnlyHistory: true,
            toolCalls: [
              {
                id: `turn-${++turn}`,
                type: "function" as const,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
          if (!readThisPage) {
            readThisPage = true;
            return call("extract_jobs", { pageType: "search_results" });
          }
          const next = (await hands.observe()).links.find(
            (link) => link.label === "Next",
          );
          if (next) {
            readThisPage = false;
            return call("next_page", { ref: next.ref });
          }
          return call("finish", {
            reason: "Read pages 1 to 6 of 6.",
            coverageComplete: true,
            remainingWork: [],
          });
        },
      },
      jobExtractor: {
        extractJobsFromPage: (input) =>
          Promise.resolve(
            [
              ...input.pageText.matchAll(
                /([^\n\]]+?) → (http:\/\/\S+\/longboard\/job\/(\d+))/gu,
              ),
            ]
              .filter(
                ([, , url]) => !input.excludedCanonicalUrls?.includes(url!),
              )
              .slice(0, input.maxJobs)
              .map(([, title, url, id]) =>
                JobPostingSchema.parse({
                  source: "target_site",
                  sourceJobId: id,
                  title: title!.trim(),
                  company: "Replica employer",
                  location: "Remote, Europe",
                  description: `${title} on the Longboard replica.`,
                  canonicalUrl: url,
                  salaryText: null,
                  applyPath: "unknown",
                  easyApplyEligible: false,
                  discoveredAt: new Date().toISOString(),
                }),
              ),
          ),
      },
    });
    expect(new Set(result.jobs.map((job) => job.canonicalUrl)).size).toBe(60);
    expect(requests).toHaveLength(12);
    for (let turn = 1; turn < requests.length; turn++) {
      const previous = requests[turn - 1]!;
      expect(requests[turn]!.slice(0, previous.length)).toEqual(previous);
    }
    const last = JSON.stringify(requests.at(-1));
    expect(
      last.match(/Full search observation search_view_\d+/gu),
    ).toHaveLength(6);
    expect(last.length).toBeLessThan(256_000);
  } finally {
    await browser.close();
    server.kill();
  }
}, 60_000);
