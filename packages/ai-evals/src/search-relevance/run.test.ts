import { describe, expect, it } from "vitest";
import {
  coverageHonest,
  gradeRanking,
  recordedReader,
  runSearchRelevance,
  tokenCostSummary,
  turnKey,
  type ModelTape,
} from "./run";
import type { LLMClient } from "@nestor/browser-agent";
import type { LabelledListing, RecordedBoard } from "./corpus";
import { loadCorpus } from "./corpus";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

describe("manual search relevance eval measurements", () => {
  it("reports cost per persona, includes empty boards, and does not double-count cached or reasoning tokens", () => {
    const boards = [
      {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
      },
      {
        inputTokens: 20,
        outputTokens: 10,
        cachedInputTokens: 15,
        reasoningTokens: 6,
      },
      {
        inputTokens: 40,
        outputTokens: 30,
        cachedInputTokens: 20,
        reasoningTokens: 10,
      },
      {
        inputTokens: 80,
        outputTokens: 20,
        cachedInputTokens: 80,
        reasoningTokens: 20,
      },
    ].map((usage) => ({ usage }));
    expect(tokenCostSummary(boards)).toEqual({
      boards: 4,
      totalTokens: 200,
      medianTokensPerBoard: 50,
    });
    expect(tokenCostSummary([])).toEqual({
      boards: 0,
      totalTokens: 0,
      medianTokensPerBoard: null,
    });
  });
  it("keeps missing-usage estimates separate when totalling multiple boards", () => {
    const boards = [
      {
        usage: {
          inputTokens: 120,
          outputTokens: 40,
          cachedInputTokens: 80,
          reasoningTokens: 20,
        },
      },
      {
        usage: {
          inputTokens: 50,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          estimated: {
            calls: 1,
            inputTokens: 0,
            outputTokens: 3,
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        },
      },
      {
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          estimated: {
            calls: 2,
            inputTokens: 70,
            outputTokens: 5,
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        },
      },
    ];
    const original = JSON.stringify(boards);
    expect(tokenCostSummary(boards)).toEqual({
      boards: 3,
      totalTokens: 210,
      medianTokensPerBoard: 50,
      estimated: {
        calls: 3,
        inputTokens: 70,
        outputTokens: 8,
        method: "utf8_bytes_div_4_visible_only",
      },
    });
    expect(JSON.stringify(boards)).toBe(original);
  });
  it("replays the published rankings and every labelled job without a provider", async () => {
    const directory = new URL("../../fixtures/search-relevance/", import.meta.url);
    const corpus = await loadCorpus(fileURLToPath(directory));
    const recording = async (file: string): Promise<unknown> =>
      JSON.parse(
        gunzipSync(await readFile(new URL(file, directory))).toString("utf8"),
      );
    const tape = (await recording("fit-quality-tape.json.gz")) as ModelTape;
    const expected = (await recording("fit-quality-report.json.gz")) as
      Awaited<ReturnType<typeof runSearchRelevance>> & { corpusDigest: string };
    expect(tape.corpusDigest).toBe(corpus.digest);
    expect(expected.corpusDigest).toBe(corpus.digest);
    const replay = await runSearchRelevance({
      boards: corpus.boards,
      labels: corpus.manifest.listings,
      tape,
    });
    expect(replay.errors).toEqual([]);
    expect(replay.freshCalls).toBe(0);
    expect(replay.replayedCalls).toBeGreaterThan(0);
    expect(replay.coverage.flatMap((board) => board.missingRecordings)).toEqual([]);
    expect(replay.coverage).toEqual(expected.coverage);
    // Ignore wall time and the timestamp written when a fit is materialized.
    const outcomes = (report: typeof replay) =>
      report.personas.map(({ persona, boards, top10, endToEnd }) => ({
        persona,
        endToEnd,
        ranking: top10.map(({ url }) => url),
        jobs: boards.flatMap(({ rows }) =>
          rows.map(({ url, status, fit }) => ({ url, status, score: fit?.score })),
        ),
      }));
    expect(outcomes(replay)).toEqual(outcomes(expected));
    expect(replay.passed).toBe(true);
  }, 30_000);
  it("counts a screened-out relevant listing as a recall miss and ranks across boards", () => {
    const labels: LabelledListing[] = Array.from({ length: 12 }, (_, i) => ({
      board: i < 6 ? "first" : "second",
      url: `https://example.com/${i}`,
      title: `Job ${i}`,
      labels: {
        person: { relevant: i < 10, reason: "Frozen independent label" },
      },
    }));
    const ranked = [11, 10, 0, 1, 2, 3, 4, 5, 6, 7].map((i) => labels[i]!.url);
    const result = gradeRanking(labels, "person", ranked, new Set(ranked));
    expect(result).toMatchObject({
      relevant: 10,
      found: 8,
      recall: 0.8,
      relevantInTop10: 8,
      targetsMet: false,
    });
    expect(result.missed.map((entry) => entry.title)).toEqual([
      "Job 8",
      "Job 9",
    ]);
  });
  it("requires observed vacancies or explicit empty evidence for complete coverage", () => {
    expect(coverageHonest(true, 0, 10)).toBe(false);
    expect(coverageHonest(true, 2, 0)).toBe(false);
    expect(coverageHonest(false, 2, 0)).toBe(true);
    expect(coverageHonest(true, 2, 10)).toBe(true);
    expect(coverageHonest(true, 2, 0, true)).toBe(true);
    expect(coverageHonest(true, 0, 0, true)).toBe(false);
  });
  it("cannot reuse a recorded model answer after a prompt or route change", () => {
    const request = [{ role: "user" as const, content: "Original" }];
    const key = turnKey([request, [], { reasoningTask: "fit_batch" }], {
      model: "one",
    });
    expect(
      turnKey(
        [
          request,
          [],
          { reasoningTask: "fit_batch", signal: new AbortController().signal },
        ],
        { model: "one" },
      ),
    ).toBe(key);
    expect(
      turnKey(
        [
          [{ role: "user", content: "Changed" }],
          [],
          { reasoningTask: "fit_batch" },
        ],
        { model: "one" },
      ),
    ).not.toBe(key);
    expect(
      turnKey([request, [], { reasoningTask: "fit_batch" }], { model: "two" }),
    ).not.toBe(key);
  });
  it("fails closed on unrecorded pages and preserves HTTP errors", async () => {
    const board: RecordedBoard = {
      source: { id: "public", label: "Public", url: "https://example.com" },
      cards: [],
      responses: [
        {
          url: "https://example.com/missing",
          finalUrl: "https://example.com/missing",
          method: "GET",
          status: 404,
          html: "Page not found",
          capturedAt: "2026-10-26T00:00:00Z",
        },
      ],
    };
    const reader = recordedReader(board);
    await expect(
      reader.readPage("https://example.com/missing", {}),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      reader.readPage("https://example.com/new", {}),
    ).rejects.toThrow("network is disabled");
    expect(reader.reads).toHaveLength(1);
    expect(reader.missing).toEqual(["https://example.com/new"]);
  });
  it("matches recorded read-only feed queries regardless of JSON property order", async () => {
    const reader = recordedReader({
      source: { id: "public", label: "Public", url: "https://example.com" },
      cards: [],
      responses: [
        {
          url: "https://example.com/jobs",
          finalUrl: "https://example.com/jobs",
          method: "POST",
          status: 200,
          capturedAt: "2026-10-26T00:00:00Z",
          body: { offset: 0, facets: {} },
          html: '{"jobs":[]}',
        },
      ],
    });
    const options = { rendered: false, jsonQuery: { facets: {}, offset: 0 } };
    await expect(
      reader.readPage("https://example.com/jobs", options),
    ).resolves.toMatchObject({ html: '{"jobs":[]}' });
  });
  it("preserves identical job IDs and strict offline tape replay across varied concurrent page_read completion orders", async () => {
    const makeHtml = (title: string) =>
      `<main><h1>${title}</h1><p>${title} building React and TypeScript SaaS products. ${"Detailed responsibilities and scope. ".repeat(750)}</p></main>`;
    const listings = [
      { url: "https://example.test/jobs/alpha", title: "Senior Product Engineer Alpha" },
      { url: "https://example.test/jobs/beta", title: "Staff Product Engineer Beta" },
      { url: "https://example.test/jobs/gamma", title: "Frontend Product Engineer Gamma" },
    ];
    const board: RecordedBoard = {
      source: { id: "synthetic", label: "Synthetic", url: "https://example.test/jobs" },
      cards: listings.map((entry) => ({
        url: entry.url,
        title: entry.title,
        text: `${entry.title}\nRemote - US`,
        locationHint: "Remote - US",
        sourceId: "synthetic",
        sourceLabel: "Synthetic",
        cardFingerprint: `fp:${entry.url}`,
      })),
      responses: [
        {
          url: "https://example.test/jobs",
          finalUrl: "https://example.test/jobs",
          method: "GET",
          status: 200,
          capturedAt: "2026-10-26T00:00:00Z",
          html: `<main>${listings.map((entry) => `<article class="job"><h2><a href="${entry.url}">${entry.title}</a></h2><p>Remote - US</p></article>`).join("")}</main>`,
        },
        ...listings.map((entry) => ({
          url: entry.url,
          finalUrl: entry.url,
          method: "GET",
          status: 200,
          capturedAt: "2026-10-26T00:00:00Z",
          html: makeHtml(entry.title),
        })),
      ],
    };
    const labels: LabelledListing[] = listings.map((entry) => ({
      board: "synthetic",
      url: entry.url,
      title: entry.title,
      labels: {
        volume: { relevant: true, reason: "Relevant broad match" },
        close: { relevant: true, reason: "Relevant focused match" },
      },
    }));

    const fitListingOrders: Array<Array<{ id: number; url: string }>> = [];
    // Simulate a live run where concurrent page_read batches finish in reverse order (Gamma -> Beta -> Alpha).
    const liveDelays: Record<string, number> = {
      "Senior Product Engineer Alpha": 45,
      "Staff Product Engineer Beta": 20,
      "Frontend Product Engineer Gamma": 0,
    };
    const liveClient: LLMClient = {
      chatWithTools: async (messages, _tools, options) => {
        const stage = options?.reasoningTask ?? "unknown";
        const payload = JSON.parse(String(messages[1]?.content ?? "{}")) as {
          titles?: Array<[number, string]>;
          listings?: Array<{ id: number; title: string; url?: string; listingUrl?: string }>;
        };
        if (stage === "listing_screen") {
          return {
            content: JSON.stringify({
              keep: (payload.titles ?? []).map(([index]) => ({ index, verdict: 1 })),
            }),
            usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        }
        if (stage === "page_read") {
          const firstTitle = payload.listings?.[0]?.title ?? "";
          const delay = liveDelays[firstTitle] ?? 0;
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          return {
            content: JSON.stringify({
              jobs: (payload.listings ?? []).map((item) => ({
                id: item.id,
                title: item.title,
                company: "Synthetic Co",
                location: "Remote - US",
                workModes: ["remote"],
                sourceJobId: null,
                employmentType: "Full-time",
                seniority: null,
                salaryText: null,
                canonicalUrl: item.url,
                applyUrl: null,
                closed: false,
                isListing: true,
                index: false,
                fullListingRead: true,
              })),
            }),
            usage: { inputTokens: 200, outputTokens: 60, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        }
        if (stage === "fit_batch") {
          fitListingOrders.push(
            (payload.listings ?? []).map((item) => ({
              id: item.id,
              url: item.listingUrl ?? "",
            })),
          );
          return {
            content: JSON.stringify({
              fits: (payload.listings ?? []).map((item) => ({
                id: item.id,
                s: 88,
                why: "Strong US remote React/TypeScript product match.",
                w: "US remote; strong match",
                r: { status: "strong", reason: "Matching product duties" },
                p: { status: "aligned", reason: "US remote matches" },
                c: { status: "strong", reason: "Direct experience" },
                h: { status: "met", reason: "Requirements met" },
                e: {
                  status: "compatible",
                  quote: "Remote - US",
                  explanation: "Remote US role fits Chicago.",
                  kind: "country_remote",
                  countries: "US",
                },
                pay: {
                  minimum: null,
                  maximum: null,
                  currency: null,
                  interval: null,
                  basis: null,
                  quote: "",
                },
              })),
            }),
            usage: { inputTokens: 300, outputTokens: 90, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        }
        throw new Error(`Unexpected stage ${stage}`);
      },
    };

    const tape: ModelTape = {
      corpusDigest: "synthetic-digest",
      assessmentDate: "2026-12-13",
      route: { primaryModel: "synthetic-model" },
      turns: [],
    };
    const liveReport = await runSearchRelevance({
      boards: [board],
      labels,
      tape,
      live: liveClient,
      maxCalls: 20,
    });
    expect(liveReport.errors).toEqual([]);
    expect(liveReport.freshCalls).toBe(7); // 2 screens + 3 page_reads (shared across personas) + 2 fits
    // Both personas must receive jobs in canonical card order with identical IDs 1, 2, 3 despite reverse page_read completion.
    const expectedOrder = listings.map((entry, index) => ({
      id: index + 1,
      url: entry.url,
    }));
    expect(fitListingOrders).toEqual([expectedOrder, expectedOrder]);

    // Strict offline replay (0ms synchronous completion order) must match every recorded turn exactly.
    const replayReport = await runSearchRelevance({
      boards: [board],
      labels,
      tape,
    });
    expect(replayReport.errors).toEqual([]);
    expect(replayReport.freshCalls).toBe(0);
    expect(replayReport.replayedCalls).toBe(10); // 2 screens + 6 page_reads + 2 fits
    expect(replayReport.personas.every((persona) => persona.found === 3)).toBe(true);

    // Strict tape matching remains enforced: changing a recorded listing breaks the exact fit_batch key.
    const alteredBoard: RecordedBoard = {
      ...board,
      responses: board.responses.map((entry) =>
        entry.url === listings[0]!.url
          ? { ...entry, html: `${entry.html}<p>Altered prompt requirement.</p>` }
          : entry,
      ),
    };
    const strictCheck = await runSearchRelevance({
      boards: [alteredBoard],
      labels,
      tape,
    });
    expect(strictCheck.errors.some((message) => message.includes("No exact model recording"))).toBe(
      true,
    );
  });
});
