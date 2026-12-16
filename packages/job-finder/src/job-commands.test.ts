import { createServer } from "node:http";
import { JOB_COMMANDS, type JobSearchStatus } from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import { assistantCommandTools } from "./assistant/command-tools";
import {
  probeJobSources,
  providerBoardKeyForUrl,
} from "./assistant/tools/job-source-probe";
import { createJobCommandRunner, type JobSearchControl } from "./job-commands";

const store = openJobStore(":memory:");
afterEach(() => {
  store.db.exec("DELETE FROM jobs; DELETE FROM searches;");
});

function job(n: number) {
  return {
    title: `Designer ${n}`,
    company: "Acme",
    location: "Remote",
    workModes: [],
    url: `https://jobs.example.test/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

describe("preview_source_lead", () => {
  const url = "https://boards.greenhouse.io/example";
  const run = createJobCommandRunner({ store });
  afterEach(() => vi.unstubAllGlobals());

  it("accepts one board only and stays out of the Assistant catalog", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    expect(JOB_COMMANDS.preview_source_lead.effect).toBe("read");
    expect(
      assistantCommandTools(JOB_COMMANDS, run, { group: "jobs" }).map(
        (tool) => tool.name,
      ),
    ).not.toContain("preview_source_lead");
    await expect(
      run("preview_source_lead", { url, urls: [url] }),
    ).rejects.toThrow();
    const invalid = await run("preview_source_lead", { url: "bad address" });
    expect(invalid.warning).toContain("Invalid");
    expect(invalid).toMatchObject({
      evidence: null,
      count: null,
      openings: [],
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps every feed row paired and matches only normalized listing URLs without writing or starting search", async () => {
    const search = vi.fn();
    const preview = createJobCommandRunner({ store, search });
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...job(1), url: `${url}/jobs/2?utm_source=board` }],
    });
    const jobs = Array.from({ length: 32 }, (_, index) => ({
      id: index + 1,
      title: "Designer 1",
      absolute_url: `${url}/jobs/${index + 1}`,
      location: { name: index % 2 ? "Berlin" : "Remote" },
      first_published: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    }));
    const request = vi.fn().mockResolvedValueOnce(Response.json({ jobs }));
    vi.stubGlobal("fetch", request);
    const writes = () => store.sql("SELECT total_changes() AS writes").get();
    const before = writes();
    const result = await preview("preview_source_lead", { url });
    expect(new Date(result.checkedAt).toISOString()).toBe(result.checkedAt);
    expect(result).toEqual({
      checkedAt: result.checkedAt,
      evidence: "feed",
      warning: null,
      count: jobs.length,
      openings: jobs.map((row) => ({
        title: row.title,
        location: row.location.name,
        postedAt: row.first_published,
        url: row.absolute_url,
        savedJobId: row.id === 2 ? saved.ids[0] : null,
      })),
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(writes()).toEqual(before);
    expect(search).not.toHaveBeenCalled();
  });

  it("distinguishes an empty feed, a partial feed and a page with only links", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ jobs: [] }))
        .mockResolvedValueOnce(
          Response.json({
            jobs: [
              { id: 1, title: "Designer", absolute_url: `${url}/jobs/1` },
              {},
            ],
          }),
        )
        .mockResolvedValueOnce(
          new Response(`<a href="${url}/jobs/1">Designer</a>`),
        ),
    );
    expect(await run("preview_source_lead", { url })).toMatchObject({
      evidence: "feed",
      count: 0,
      warning: null,
      openings: [],
    });
    const partial = await run("preview_source_lead", { url });
    expect(partial.warning).toContain("skipped");
    expect(partial).toMatchObject({
      evidence: "feed",
      count: 1,
      openings: [{ title: "Designer", location: null, postedAt: null }],
    });
    const links = await run("preview_source_lead", {
      url: "https://example.test/jobs",
    });
    expect(links.warning).toContain("Could not verify");
    expect(links).toMatchObject({
      evidence: "page",
      count: null,
      openings: [{ title: "Designer", url: `${url}/jobs/1`, unverified: true }],
    });
  });

  it("reports feed failure alongside the page's own records or error", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
          new Response(`<a href="/jobs/other">Designer</a>
            <script type="application/ld+json">
              {"@type":"JobPosting","title":"Editor","datePosted":"2026-01-05"}
            </script>`),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 403 })),
    );
    const page = await run("preview_source_lead", { url });
    expect(page.warning).toContain("HTTP 404");
    expect(page.warning).toContain("only some openings");
    expect(page.evidence).toBe("page");
    expect(page.count).toBe(1);
    expect(page.openings).toEqual([
      {
        title: "Editor",
        location: null,
        url: null,
        postedAt: "2026-01-05",
        savedJobId: null,
      },
    ]);
    const failed = await run("preview_source_lead", { url });
    expect(failed.warning).toContain("HTTP 503");
    expect(failed.warning).toContain("HTTP 403");
    expect(failed.count).toBeNull();
    expect(failed.openings).toEqual([]);
  });
});

describe("save_source_openings", () => {
  const url = "https://jobs.ashbyhq.com/example";
  const first = `${url}/role-1`;
  const second = `${url}/role-2`;
  const jobs = [first, second].map((jobUrl, i) => ({
    id: `role-${i + 1}`,
    jobUrl,
    applyUrl: `${jobUrl}/application`,
    title: "Designer",
    location: i ? "Prague" : "Berlin",
    descriptionPlain: i ? "Make illustration tools." : "Design mobile apps.",
    department: i ? "Graphics" : "Mobile",
    publishedAt: "2026-01-03T09:00:00.000Z",
  }));
  const run = createJobCommandRunner({ store });
  afterEach(() => vi.unstubAllGlobals());

  it("exposes the same explicit opening selection to the Assistant and the app", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    expect(JOB_COMMANDS.save_source_openings.effect).toBe("local_write");
    expect(
      assistantCommandTools(JOB_COMMANDS, run, { group: "jobs" }).map(
        (tool) => tool.name,
      ),
    ).toContain("save_source_openings");
    for (const input of [
      { url, openingUrls: [] },
      { url, openingUrls: ["file:///local"] },
      { url, openingUrls: [first], description: "Forged" },
    ])
      await expect(run("save_source_openings", input)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("re-reads only the board, saves the selected body and employer links, and scores just that job", async () => {
    const request = vi.fn((target: string | URL) =>
      String(target).includes("api.ashbyhq.com")
        ? Promise.resolve(Response.json({ jobs }))
        : Promise.resolve(
            new Response("<html><head><title>Example Jobs</title></head></html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
          ),
    );
    vi.stubGlobal("fetch", request);
    const scoreUnscored = vi.fn(() => Promise.resolve(1));
    const start = vi.fn();
    const save = createJobCommandRunner({
      store,
      search: () =>
        Promise.resolve({
          start,
          scoreUnscored,
          stop: vi.fn(),
          retrySource: vi.fn(),
          keepReading: vi.fn(),
          status: vi.fn(),
        }),
    });
    const [probe] = await probeJobSources({
      urls: [url],
      existingSiteUrls: [],
    });
    expect(probe?.sampleJobs[1]?.description).toBe(jobs[1]!.descriptionPlain);
    expect(JSON.stringify(probe)).not.toContain("sourceIntelligence");
    const removed = `${url}/gone`;
    const unrelated = "https://other.example.test/role-2";
    const result = await save("save_source_openings", {
      url,
      openingUrls: [second, removed, second, unrelated, removed],
    });
    const id = result.saved[0]!.id;
    expect(result).toEqual({
      saved: [{ url: second, id, stage: "found", added: true }],
      missing: [removed, unrelated],
    });
    const identity = providerBoardKeyForUrl(url);
    expect(identity).toBeTruthy();
    expect(
      await save("match_recommended_sites", {
        urls: [url, url, url],
        examples: [first, second, null],
      }),
    ).toEqual([
      { url, identity, saved: null },
      {
        url,
        identity,
        saved: null,
        savedOpening: { url: second, id },
      },
      { url, identity, saved: null },
    ]);
    expect(store.getJob(id)).toMatchObject({
      title: "Designer",
      location: "Prague",
      url: second,
      applyUrl: jobs[1]!.applyUrl,
      description: jobs[1]!.descriptionPlain,
      postedAt: jobs[1]!.publishedAt,
      facts: { fullListingRead: true, department: "Graphics" },
      sightings: [{ sourceId: "page:jobs.ashbyhq.com", url: second }],
      searchId: null,
    });
    expect(store.findKnownUrls([url, first, second])).toEqual([second]);
    expect(store.unscoredJobIds(10)).toEqual([id]);
    expect(scoreUnscored).toHaveBeenCalledExactlyOnceWith(true, [id]);
    expect(start).not.toHaveBeenCalled();
    expect((await save("list_sites", {})).total).toBe(0);
    // 1 feed read for probeJobSources, 1 feed read + 1 board metadata read for save_source_openings (never per-posting reads).
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1]?.[0]).toBe(request.mock.calls[0]?.[0]);
    expect(request.mock.calls[2]?.[0]).toBe(url);
    const again = await save("save_source_openings", {
      url,
      openingUrls: [first],
    });
    expect(again.saved[0]).toMatchObject({ url: first, added: true });
    expect(again.saved[0]!.id).not.toBe(id);
    expect(store.stageCounts().found).toBe(2);
    expect(store.findKnownUrls([url])).toEqual([]);
  });

  it("saves the last of thousands using the current feed even if its order changes", async () => {
    const others = Array.from({ length: 2000 }, (_, i) => ({
      id: `other-${i}`,
      title: "Designer",
      jobUrl: `${url}/other-${i}`,
      descriptionPlain: "Other vacancy.",
    }));
    let feedCalls = 0;
    const request = vi.fn((target: string | URL) => {
      if (String(target).includes("api.ashbyhq.com")) {
        feedCalls += 1;
        return Promise.resolve(
          Response.json({
            jobs:
              feedCalls === 1
                ? [jobs[0], ...others]
                : [...others, { ...jobs[0], descriptionPlain: "Updated body." }],
          }),
        );
      }
      return Promise.resolve(
        new Response("<html><head><title>Example Jobs</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    });
    vi.stubGlobal("fetch", request);
    const preview = await run("preview_source_lead", { url });
    const result = await run("save_source_openings", {
      url,
      openingUrls: [preview.openings[0]!.url],
    });
    expect(result.saved).toHaveLength(1);
    expect(store.getJob(result.saved[0]!.id)).toMatchObject({
      url: first,
      description: "Updated body.",
    });
    expect(store.stageCounts().found).toBe(1);
    expect(feedCalls).toBe(2);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("hydrates only requested board rows, keeps the original card and reports missing and failed pages separately", async () => {
    const paths: string[] = [];
    const ld = (value: unknown) =>
      `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
    const record = { "@type": "JobPosting", title: "Engineer" };
    const server = createServer((request, response) => {
      const path = request.url!;
      paths.push(path);
      response.setHeader("Content-Type", "text/html");
      switch (path) {
        case "/careers/":
          response.end(
            ld(
              ["one", "two", "gone", "busy", "plain"].map((url) => ({
                ...record,
                url,
              })),
            ) +
              '<article><h2><a href="one">Engineer</a></h2><p class="location">Vienna</p>Hybrid, 2 days per week.</article>' +
              '<article><h2><a href="card">Editor</a></h2><p class="company">Ink</p><p class="location">Prague</p></article>' +
              '<a href="/about">About</a>',
          );
          break;
        case "/careers/one":
          response.writeHead(302, { Location: "/vacancy/1" }).end();
          break;
        case "/vacancy/1":
          response.end(
            ld([
              {
                ...record,
                url: "/other",
                description:
                  "Another much longer description for an unrelated engineer.",
              },
              {
                ...record,
                url: "/vacancy/1",
                description: "<p>Build tools &amp; APIs.</p>",
                hiringOrganization: { name: "Studio" },
                jobLocationType: "TELECOMMUTE",
                applicantLocationRequirements: [{ name: "Austria" }],
                directApply: true,
                datePosted: "2026-12-07",
                employmentType: "FULL_TIME",
              },
            ]) + "<main>Must reside in Austria.</main>",
          );
          break;
        case "/careers/card":
          response.end(
            ld({ ...record, title: "Editor", description: "Edit books." }),
          );
          break;
        case "/careers/plain":
          response.end(
            "<main><h1>Engineer</h1><p>Develop accessible apps.</p></main>",
          );
          break;
        default:
          response.writeHead(path === "/careers/busy" ? 503 : 410).end();
      }
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No port");
      const origin = `http://127.0.0.1:${address.port}`;
      const board = origin + "/careers/";
      const landing = origin + "/vacancy/1";
      const preview = await run("preview_source_lead", { url: board });
      expect(paths).toEqual(["/careers/"]);
      const result = await run("save_source_openings", {
        url: board,
        openingUrls: [
          "one",
          "busy",
          "gone",
          "card",
          "plain",
          "removed",
          "one",
        ].map((id) => board + id),
      });
      expect(result.saved.map((item) => item.url)).toEqual([
        board + "one",
        board + "card",
        board + "plain",
      ]);
      expect(result.missing).toEqual([board + "gone", board + "removed"]);
      expect(result.failed).toMatchObject([{ url: board + "busy" }]);
      expect(result.failed?.[0]?.reason).toContain("503");
      expect(paths.sort()).toEqual([
        "/careers/",
        "/careers/",
        "/careers/busy",
        "/careers/card",
        "/careers/gone",
        "/careers/one",
        "/careers/plain",
        "/vacancy/1",
      ]);
      expect(preview.openings[0]).toMatchObject({
        url: board + "one",
        location: "Vienna",
      });
      expect(preview.openings.at(-1)).toMatchObject({
        url: board + "card",
        location: "Prague",
        unverified: true,
      });
      const [firstJob, card, plain] = result.saved.map(({ id }) =>
        store.getJob(id),
      );
      expect(firstJob).toMatchObject({
        url: landing,
        applyUrl: landing,
        title: "Engineer",
        company: "Studio",
        location: "Remote (Austria)",
        description: "Build tools & APIs.",
        employmentType: "Full-Time",
        postedAt: "2026-12-07T00:00:00.000Z",
        workModes: ["remote"],
        facts: {
          listingLocation: "Vienna",
          fullListingRead: true,
        },
      });
      expect(firstJob?.facts.listingCardText).toContain("2 days per week");
      expect(firstJob?.facts.listingCardText).toContain(
        "Must reside in Austria",
      );
      expect(card).toMatchObject({
        title: "Editor",
        company: "Ink",
        location: "Prague",
        description: "Edit books.",
      });
      expect(plain?.description).toContain("Develop accessible apps.");
      expect(store.findKnownUrls([board, board + "one", landing])).toEqual([
        board + "one",
        landing,
      ]);
      expect((await run("list_sites", {})).total).toBe(0);
      expect(store.unscoredJobIds(10).sort()).toEqual(
        result.saved.map(({ id }) => id).sort(),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("reads title-only redirected feed selections via the provider and credits the original board", async () => {
    const redirect = new Response("");
    Object.defineProperty(redirect, "url", { value: url });
    const request = vi
      .fn()
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(
        Response.json({ jobs: [{ ...jobs[0], descriptionPlain: null }] }),
      )
      .mockResolvedValueOnce(
        Response.json({
          jobs: [
            {
              ...jobs[0],
              company_name: "Design Co",
              secondaryLocations: [{ location: "Vienna" }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ jobs: [] }));
    vi.stubGlobal("fetch", request);
    const result = await run("save_source_openings", {
      url: "https://example.test/careers",
      openingUrls: [first],
    });
    const saved = store.getJob(result.saved[0]!.id);
    expect(saved?.facts.listingCardText).toContain("Vienna");
    expect(saved).toMatchObject({
      url: first,
      description: jobs[0]!.descriptionPlain,
      company: "Design Co",
      facts: { fullListingRead: true },
      sightings: [{ sourceId: "page:example.test", url: first }],
    });
    expect(
      await run("save_source_openings", { url, openingUrls: [second] }),
    ).toEqual({
      saved: [],
      missing: [second],
    });
    expect(store.stageCounts().found).toBe(1);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("returns existing stages without replacing moved jobs, even for a tracked URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ jobs })));
    const search = vi.fn();
    const save = createJobCommandRunner({ store, search });
    const [a, b] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        { ...job(1), url: `${first}?utm_source=referral` },
        { ...job(2), url: second },
      ],
    }).ids as [number, number];
    store.setStage([a], "hidden");
    store.setStage([b], "applied");
    const before = [store.getJob(a), store.getJob(b)];
    expect(
      await save("save_source_openings", { url, openingUrls: [second, first] }),
    ).toEqual({
      saved: [
        { url: second, id: b, stage: "applied", added: false },
        { url: first, id: a, stage: "hidden", added: false },
      ],
      missing: [],
    });
    expect([store.getJob(a), store.getJob(b)]).toEqual(before);
    expect(search).not.toHaveBeenCalled();
  });

  it("uses a page's own structured record, never adjacent links or incomplete records", async () => {
    const board = "https://careers.example.test";
    const html = `<a href="/link">Design lead</a>
      <script type="application/ld+json">[
        {"@type":"JobPosting","url":"/1","title":"Writer","datePosted":"2026-03-01","hiringOrganization":{"name":"Studio"},"jobLocation":"Vienna","description":"<p>Write docs &amp; tutorials.</p>"},
        {"@type":"JobPosting","url":"/2","title":"Editor"},
        {"@type":"JobPosting","title":"Manager","description":"Lead the team."}
      ]</script>`;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.resolve(new Response(html))),
    );
    const result = await run("save_source_openings", {
      url: board,
      openingUrls: [`${board}/1`, `${board}/2`, `${board}/link`],
    });
    expect(result.missing).toEqual([`${board}/link`]);
    expect(result.failed).toMatchObject([{ url: `${board}/2` }]);
    expect(result.failed?.[0]?.reason).toContain("several postings");
    expect(result.saved).toHaveLength(1);
    expect(store.getJob(result.saved[0]!.id)).toMatchObject({
      title: "Writer",
      company: "Studio",
      location: "Vienna",
      postedAt: "2026-03-01T00:00:00.000Z",
      url: `${board}/1`,
      description: "Write docs & tutorials.",
      facts: { fullListingRead: true },
    });
  });

  it("reads only a selected Assistant link and credits its disabled board without modifying settings", async () => {
    const local = openJobStore(":memory:");
    try {
      const save = createJobCommandRunner({ store: local });
      const board = "https://example.test/careers";
      const link = "https://publisher.test/jobs/12";
      await save("add_sites", { text: board });
      const site = (await save("list_sites", {})).rows[0]!;
      await save("update_site", {
        id: site.id,
        enabled: false,
        label: "Studio",
      });
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(
            `<a href="${link}">Learn more</a><a href="/about">About</a>`,
          ),
        )
        .mockResolvedValueOnce(
          new Response(`<script type="application/ld+json">{
          "@type":"WebPage","mainEntity":{"@type":"JobPosting","identifier":{"value":"12"},
          "title":"Writer","hiringOrganization":{"name":"Studio"},"jobLocation":"Paris",
          "applicantLocationRequirements":{"name":"France"},"description":"Write guides."}}</script>`),
        );
      vi.stubGlobal("fetch", request);
      const result = await save("save_source_openings", {
        url: board,
        openingUrls: [link, "https://publisher.test/jobs/13"],
      });
      expect(request.mock.calls.map(([address]) => address)).toEqual([
        board,
        link,
      ]);
      expect(result.missing).toEqual(["https://publisher.test/jobs/13"]);
      expect(local.getJob(result.saved[0]!.id)).toMatchObject({
        title: "Writer",
        company: "Studio",
        description: "Write guides.",
        url: link,
        location: "Paris; Applicant location requirements: France",
        sightings: [
          { sourceId: String(site.id), sourceLabel: "Studio", url: link },
        ],
      });
      expect(await save("get_site", { id: site.id })).toMatchObject({
        enabled: false,
      });
    } finally {
      local.close();
    }
  });

  it("does not merge tenants that reuse requisition numbers or lose history when the board fails", async () => {
    const otherBoard = "https://jobs.ashbyhq.com/other";
    const other = otherBoard + "/role-1";
    let apiCalls = 0;
    const request = vi.fn((target: string | URL) => {
      const href = String(target);
      if (href === url || href === otherBoard) {
        if (apiCalls >= 2) return Promise.resolve(new Response(null, { status: 503 }));
        return Promise.resolve(
          new Response(
            `<html><head><title>${href === otherBoard ? "Other" : "Example"} Jobs</title></head></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          ),
        );
      }
      apiCalls += 1;
      if (apiCalls === 1) return Promise.resolve(Response.json({ jobs }));
      if (apiCalls === 2) {
        return Promise.resolve(
          Response.json({
            jobs: [
              { ...jobs[0], jobUrl: other, applyUrl: other + "/application" },
            ],
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 503 }));
    });
    vi.stubGlobal("fetch", request);
    const a = await run("save_source_openings", { url, openingUrls: [first] });
    const b = await run("save_source_openings", {
      url: otherBoard,
      openingUrls: [other],
    });
    expect(b.saved[0]?.added).toBe(true);
    const id = a.saved[0]!.id;
    expect(b.saved[0]?.id).not.toBe(id);
    store.setStage([id], "hidden");
    const previous = store.getJob(id);
    expect(
      await run("save_source_openings", { url, openingUrls: [first, second] }),
    ).toEqual({
      saved: [{ url: first, id, stage: "hidden", added: false }],
      missing: [],
      failed: [{ url: second, reason: "HTTP 503" }],
    });
    expect(store.getJob(id)).toEqual(previous);
  });

  it("does not score challenge pages, empty shells, unrelated listings or redirects back to the index", async () => {
    const board = "https://studio.test/careers/";
    const targets = ["challenge", "empty", "unrelated", "gone", "tracked"].map(
      (item) => board + item,
    );
    const postings = (rows: unknown[]) =>
      new Response(
        `<script type="application/ld+json">${JSON.stringify(rows)}</script>`,
      );
    const record = { "@type": "JobPosting", title: "Designer" };
    const back = new Response("All jobs");
    Object.defineProperty(back, "url", { value: board + "?utm_source=gone" });
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        postings(targets.map((url) => ({ ...record, url }))),
      )
      .mockResolvedValueOnce(
        new Response("<title>Just a moment</title><main>Please wait</main>"),
      )
      .mockResolvedValueOnce(
        new Response("<main></main><script>render()</script>"),
      )
      .mockResolvedValueOnce(
        postings([
          { ...record, url: "/elsewhere", description: "Wrong role." },
        ]),
      )
      .mockResolvedValueOnce(back)
      .mockResolvedValueOnce(
        postings([
          {
            ...record,
            url: "tracked?utm_source=board",
            description: "Make software.",
          },
        ]),
      );
    vi.stubGlobal("fetch", request);
    const result = await run("save_source_openings", {
      url: board,
      openingUrls: targets,
    });
    expect(result.missing).toEqual([targets[3]]);
    expect(result.failed?.map((item) => item.url)).toEqual(targets.slice(0, 3));
    expect(result.saved.map((item) => item.url)).toEqual([targets[4]]);
    expect(store.unscoredJobIds(10)).toEqual([result.saved[0]!.id]);
    expect(store.findKnownUrls([board])).toEqual([]);
  });

  it("rolls back the selection and notifications if a later write fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ jobs })));
    const search = vi.fn();
    const save = createJobCommandRunner({ store, search });
    const change = vi.fn();
    const unsubscribe = store.onChange(change);
    store.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON jobs
      WHEN NEW.location = 'Prague' BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    try {
      await expect(
        save("save_source_openings", { url, openingUrls: [first, second] }),
      ).rejects.toThrow("write failed");
      expect(store.stageCounts().found).toBe(0);
      expect(change).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      store.db.exec("DROP TRIGGER fail_second");
    }
  });

  it("uses the board page display name instead of a raw capitalized ATS slug when saving openings", async () => {
    const board = "https://jobs.ashbyhq.com/triggerdev";
    const posting = `${board}/senior-eng`;
    const request = vi.fn((target: string | URL) => {
      const href = String(target);
      if (href.includes("api.ashbyhq.com")) {
        return Promise.resolve(
          Response.json({
            jobs: [
              {
                id: "senior-eng",
                jobUrl: posting,
                applyUrl: `${posting}/application`,
                title: "Senior Full-Stack Engineer",
                location: "Remote",
                descriptionPlain: "Build durable background jobs infrastructure.",
                publishedAt: "2026-12-01T10:00:00.000Z",
              },
            ],
          }),
        );
      }
      if (href === board) {
        return Promise.resolve(
          new Response(
            `<!doctype html><html><head><title>Trigger.dev Jobs</title></head><body><script>window.__appData = {"organization":{"name":"Trigger.dev"}};</script></body></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          ),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    });
    vi.stubGlobal("fetch", request);

    const result = await run("save_source_openings", {
      url: board,
      openingUrls: [posting],
    });
    expect(result.saved).toHaveLength(1);
    expect(store.getJob(result.saved[0]!.id)?.company).toBe("Trigger.dev");
  });

  it("uses Greenhouse board metadata name instead of a raw slug when saving openings", async () => {
    const board = "https://boards.greenhouse.io/triggerdev";
    const posting = `${board}/jobs/42`;
    const request = vi.fn((target: string | URL) => {
      const href = String(target);
      if (href.includes("/v1/boards/triggerdev/jobs")) {
        return Promise.resolve(
          Response.json({
            jobs: [
              {
                id: 42,
                absolute_url: posting,
                title: "Platform Engineer",
                location: { name: "Remote" },
                content: "<p>Build reliable workflows.</p>",
                first_published: "2026-12-01T10:00:00.000Z",
              },
            ],
          }),
        );
      }
      if (href === "https://boards-api.greenhouse.io/v1/boards/triggerdev") {
        return Promise.resolve(Response.json({ name: "Trigger.dev" }));
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    });
    vi.stubGlobal("fetch", request);

    const result = await run("save_source_openings", {
      url: board,
      openingUrls: [posting],
    });
    expect(result.saved).toHaveLength(1);
    expect(store.getJob(result.saved[0]!.id)?.company).toBe("Trigger.dev");
  });
});

describe("job commands", () => {
  it("saves selected recommendations once, preserves disabled aliases and undoes only the additions", async () => {
    const local = openJobStore(":memory:");
    try {
      const search = vi.fn();
      const run = createJobCommandRunner({ store: local, search });
      await run("add_sites", { text: "https://boards.greenhouse.io/acme" });
      const [existing] = (await run("list_sites", {})).rows;
      await run("update_site", { id: existing!.id, enabled: false });
      const selection = {
        requestSummary: "Remote design teams",
        sources: [
          { url: "https://job-boards.greenhouse.io/Acme/?utm_source=ad" },
          {
            url: "https://boards.greenhouse.io/studio",
            label: "Studio",
            reason: "Product design roles",
            region: "Europe",
          },
          { url: "https://job-boards.greenhouse.io/studio" },
          { url: "https://careers.example.test/jobs", label: "Independent" },
          { url: "http://www.careers.example.test/Jobs/?utm_source=ref" },
          { url: "bad address" },
        ],
      };
      const preview = await run("match_recommended_sites", {
        urls: selection.sources.slice(0, 5).map((site) => site.url),
      });
      expect(preview[0]?.saved).toEqual({
        id: existing!.id,
        label: existing!.label,
        enabled: false,
      });
      expect(preview.slice(1).every((entry) => entry.saved === null)).toBe(
        true,
      );
      expect(preview[1]?.identity).toBe(preview[2]?.identity);
      expect(preview[3]?.identity).toBe(preview[4]?.identity);
      expect((await run("list_sites", {})).rows).toHaveLength(1);
      const result = await run("add_recommended_sites", selection);
      expect(result.undoId).toBeTypeOf("number");
      expect(result).toMatchObject({
        action: "add",
        undoCount: 2,
        added: [
          {
            label: "Studio",
            provider: "greenhouse",
            reason: "Product design roles",
            region: "Europe",
            addedBy: "assistant",
          },
          { label: "Independent", provider: null },
        ],
        skippedDuplicates: [
          { existingId: existing!.id },
          { existingId: result.added[0]!.id, label: "Studio" },
          { existingId: result.added[1]!.id, label: "Independent" },
        ],
        invalid: ["bad address"],
      });
      expect(await run("get_site", { id: result.added[0]!.id })).toMatchObject({
        addedReason: "Product design roles (Europe)",
        addedRequestSummary: selection.requestSummary,
        health: "unknown",
        lastVerifiedAt: null,
      });
      expect(await run("add_recommended_sites", selection)).toMatchObject({
        added: [],
        undoCount: 0,
        undoId: null,
      });
      expect(await run("undo_site_change", { undoId: result.undoId })).toEqual({
        changed: 2,
        skipped: 0,
      });
      expect((await run("list_sites", {})).rows).toEqual([
        { ...existing, enabled: false },
      ]);
      expect(search).not.toHaveBeenCalled();
    } finally {
      local.close();
    }
  });

  it("leaves saved scores and the queue untouched when the scorer cannot start", async () => {
    const search = vi.fn(() => Promise.reject(new Error("No AI model")));
    const run = createJobCommandRunner({ store, search });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2)],
    });
    store.setFit(
      added.map((id) => ({
        id,
        score: 66,
        summary: "Existing score",
        reasons: [],
        gaps: [],
      })),
    );
    const before = added.map((id) => store.getJob(id));
    await expect(
      run("rescore_selected_jobs", { ids: [added[0]] }),
    ).rejects.toThrow("No AI model");
    await expect(run("rescore_saved_jobs", {})).rejects.toThrow("No AI model");
    expect(search).toHaveBeenCalledTimes(2);
    expect(added.map((id) => store.getJob(id))).toEqual(before);
    expect(store.unscoredJobIds(10)).toEqual([]);
    expect(added.flatMap((id) => store.fitHistory(id))).toEqual([]);
  });

  it("a saved review and its preview stay local and only still-open frozen IDs reach Fit", async () => {
    const scoreUnscored = vi.fn(() => Promise.resolve(0));
    const search = vi.fn(
      (): Promise<JobSearchControl> =>
        Promise.resolve({
          start: () => Promise.resolve(),
          stop: () => undefined,
          retrySource: () => Promise.resolve(),
          keepReading: () => Promise.resolve(),
          scoreUnscored,
          status: () => ({
            search: null,
            sources: [],
            progress: null,
            sourceRevision: 0,
          }),
        }),
    );
    const run = createJobCommandRunner({
      store,
      search,
      readScorerRoute: () => ({
        model: "muse-ember-1.1-free",
        provider: "https://opencode.ai/zen/go/v1",
      }),
    });
    const [a, b] = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2)],
    }).added as [number, number];
    store.setFit(
      [a, b].map((id) => ({
        id,
        score: 24,
        summary: "Node.js",
        reasons: [],
        gaps: [],
      })),
    );
    const filter = { stage: "found", review: "all", text: "Node.js" };
    expect((await run("list_jobs", filter)).total).toBe(2);
    expect(await run("fit_history", { id: a })).toEqual([]);
    await run("prioritize_fit", { ids: [] });
    for (const input of [
      {},
      { ids: [] },
      { filter: { ...filter, stage: "hidden" } },
      { ids: [a], filter },
    ])
      await expect(run("rescore_selected_preview", input)).rejects.toThrow();
    expect(
      await run("rescore_selected_preview", { ids: [b, b] }),
    ).toMatchObject({ rowCount: 1, ids: [b] });
    const preview = await run("rescore_selected_preview", { filter });
    expect(preview).toMatchObject({
      ids: [a, b],
      rowCount: 2,
      estimatedAllowanceUsd: 0,
      usesBaselinePricing: false,
    });
    for (const input of [{}, { ids: [] }, { filter }, { ids: [a], filter }])
      await expect(run("rescore_selected_jobs", input)).rejects.toThrow();
    store.setStage([a], "shortlisted");
    expect(await run("rescore_selected_jobs", { ids: [a] })).toMatchObject({
      queued: 0,
    });
    expect(search).not.toHaveBeenCalled();
    store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...job(3), description: "Node.js" }],
    });
    expect(
      await run("rescore_selected_jobs", { ids: preview.ids }),
    ).toMatchObject({ queued: 1 });
    expect(scoreUnscored).toHaveBeenCalledExactlyOnceWith(true, [b]);
  });

  it("shortlists and undoes through the same commands the chat uses", async () => {
    const run = createJobCommandRunner({
      store,
      search: () => Promise.reject(new Error("no search in this test")),
      currentSearch: () => null,
    });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2)],
    });
    const moved = await run("move_jobs", {
      selection: { ids: [added[0]] },
      to: "shortlisted",
    });
    expect(moved.counts).toMatchObject({ found: 1, shortlisted: 1 });
    const page = await run("list_jobs", { stage: "shortlisted" });
    expect(page.rows.map((row) => row.title)).toEqual(["Designer 1"]);
    const undone = await run("undo_move", { moveId: moved.moveId });
    expect(undone.counts).toMatchObject({ found: 2, shortlisted: 0 });
  });

  it("refuses bad input and unknown commands", async () => {
    const run = createJobCommandRunner({
      store,
      search: () => Promise.reject(new Error("no search in this test")),
      currentSearch: () => null,
    });
    await expect(run("move_jobs", { to: "applied" })).rejects.toThrow();
    await expect(
      run("delete_everything" as "stage_counts", {}),
    ).rejects.toThrow(/no job command/u);
  });

  it("starts a search with the chosen settings and reports it", async () => {
    let started: unknown = null;
    const status: JobSearchStatus = {
      search: null,
      sources: [],
      progress: null,
      sourceRevision: 0,
    };
    const search: JobSearchControl = {
      start: (settings) => {
        started = settings;
        return Promise.resolve();
      },
      retrySource: () => Promise.resolve(undefined),
      keepReading: () => Promise.resolve(undefined),
      stop: () => undefined,
      status: () => status,
      scoreUnscored: () => Promise.resolve(0),
    };
    const run = createJobCommandRunner({
      store,
      search: () => Promise.resolve(search),
      currentSearch: () => search,
    });
    await run("start_search", { depth: "thorough", picky: "strict" });
    expect(started).toMatchObject({
      depth: "thorough",
      picky: "strict",
      postedWithin: "month",
      sites: { all: true, except: [] },
    });
  });

  it("previews and queues explicit saved-job re-scores and triggers scoreUnscored(true)", async () => {
    const scoreCalls: Array<boolean | undefined> = [];
    const status: JobSearchStatus = {
      search: null,
      sources: [],
      progress: null,
      sourceRevision: 3,
    };
    const search: JobSearchControl = {
      start: () => Promise.resolve(),
      retrySource: () => Promise.resolve(undefined),
      keepReading: () => Promise.resolve(undefined),
      stop: () => undefined,
      status: () => status,
      scoreUnscored: (explicit) => {
        scoreCalls.push(explicit);
        return Promise.resolve(0);
      },
    };
    const run = createJobCommandRunner({
      store,
      search: () => Promise.resolve(search),
      currentSearch: () => search,
    });

    // Empty store returns zeroed preview and exits cleanly without kicking scoreUnscored.
    const emptyPreview = await run("rescore_saved_preview", {});
    expect(emptyPreview).toMatchObject({
      scope: "found",
      rowCount: 0,
      estimatedBatches: 0,
      estimatedListCostUsd: 0,
      estimatedAllowanceUsd: 0,
      modelLabel: "deepseek-v4.1-flash",
    });
    const emptyResult = await run("rescore_saved_jobs", {});
    expect(emptyResult).toEqual({ queued: 0, status });
    expect(scoreCalls).toEqual([]);

    const [foundCached, hiddenCached, closedHidden] = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2), job(3)],
    }).added as [number, number, number];
    store.setFit([
      {
        id: foundCached,
        score: 88,
        summary: "Strong fit",
        short: "Strong fit",
        reasons: [],
        gaps: [],
      },
      {
        id: hiddenCached,
        score: 64,
        summary: "Hidden fit",
        short: "Hidden fit",
        reasons: [],
        gaps: [],
      },
      {
        id: closedHidden,
        score: 70,
        summary: "Closed",
        short: "Closed",
        reasons: [],
        gaps: [],
      },
    ]);
    store.moveJobs({ selection: { ids: [hiddenCached] }, to: "hidden" });
    store.closeFoundUrls([store.getJob(closedHidden)!.url]);

    const foundPreview = await run("rescore_saved_preview", {});
    expect(foundPreview).toMatchObject({
      scope: "found",
      rowCount: 1,
      foundCount: 1,
      hiddenCount: 0,
      cachedCount: 1,
      deferredCount: 0,
      alreadyQueuedCount: 0,
    });

    const allPreview = await run("rescore_saved_preview", {
      scope: "found_and_hidden",
    });
    expect(allPreview).toMatchObject({
      scope: "found_and_hidden",
      rowCount: 2,
      foundCount: 1,
      hiddenCount: 1,
      cachedCount: 2,
      deferredCount: 0,
      alreadyQueuedCount: 0,
    });

    // Queue found scope -> marks foundCached stale without wiping cached ranking and calls scoreUnscored(true).
    const rescoreFound = await run("rescore_saved_jobs", { scope: "found" });
    expect(rescoreFound).toEqual({ queued: 1, status });
    expect(scoreCalls).toEqual([true]);
    expect(store.getJob(foundCached)).toMatchObject({
      fitScore: 88,
      fitSummary: "Strong fit",
      fitShort: "Strong fit",
      fitStale: true,
    });
    expect(store.getJob(hiddenCached)?.fitStale).toBe(false);

    // Re-running when all rows in scope are already pending still kicks scoreUnscored(true) and reports the active re-score count.
    const rescoreAlreadyPending = await run("rescore_saved_jobs", {
      scope: "found",
    });
    expect(rescoreAlreadyPending).toEqual({ queued: 1, status });
    expect(scoreCalls).toEqual([true, true]);

    // When all eligible rows only had an automatic pending score (fit_stale=1),
    // confirming upgrades them to forced re-scores (fit_stale=5) and reports queued=1.
    store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(foundCached);
    const rescoreUpgraded = await run("rescore_saved_jobs", { scope: "found" });
    expect(rescoreUpgraded).toEqual({ queued: 1, status });
    expect(store.getJobForFit(foundCached)?.fitForceRescore).toBe(true);
  });
});
