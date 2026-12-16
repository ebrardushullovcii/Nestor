import {
  JOB_COMMANDS,
  JobSiteYieldPageSchema,
  AssistantMessagePartSchema,
  type AssistantContextReference,
  type AssistantEvent,
  type JobCommandName,
} from "@nestor/contracts";
import { createAssistantRepository } from "@nestor/db";
import { createJobSitesStore, openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJobCommandRunner } from "../../job-commands";
import { createProfileServiceHarness } from "../../profile-service.test-support";
import { createHandleStore } from "../handle-store";
import { assistantCommandTools } from "../command-tools";
import { createScriptedAssistantModelHandle } from "../model-handle";
import type { AssistantHostPorts } from "../ports";
import { ASSISTANT_SYSTEM_PROMPT } from "../prompt";
import { AssistantSessionHost } from "../session-host";
import { assistantTestReads } from "../store-reads.test-support";
import { toConversationTool, type AssistantToolContext } from "../tool-kit";
import { readResultTool } from "./workspace-tools";
import { buildAssistantToolCatalog } from "./index";
import { probeJobSources, readSourceOpenings } from "./job-source-probe";
import {
  batchManageJobSourcesTool,
  probeJobSourcesTool,
  readJobLocationsTool,
} from "./jobs-tools";

function jsonResponse(payload: unknown, status = 200, url?: string): Response {
  const response = new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
  if (url) {
    Object.defineProperty(response, "url", { value: url });
  }
  return response;
}

function htmlResponse(
  html: string,
  options: {
    status?: number;
    headers?: Record<string, string>;
    url?: string;
  } = {},
): Response {
  const response = new Response(html, {
    status: options.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...(options.headers ?? {}),
    },
  });
  if (options.url) {
    Object.defineProperty(response, "url", { value: options.url });
  }
  return response;
}

function defaultContext(): AssistantContextReference {
  return {
    screen: "profile",
    route: "/job-finder/profile?section=sources",
    sectionLabel: "Job sites",
    focus: null,
    list: null,
    editor: null,
    browser: null,
    selectedText: null,
    mentions: [],
    attachments: [],
    capturedAt: "2026-12-09T12:00:00.000Z",
  };
}

function researchContext(handles = createHandleStore("research")) {
  const sites: { id: number; url: string; label: string; enabled: boolean }[] =
    [];
  const context = {
    ports: {
      readCommand: (name: string) =>
        Promise.resolve(
          name === "saved_jobs_by_url" ? [] : { rows: sites, nextCursor: null },
        ),
    },
    session: {
      handles,
      assertCurrent: () => undefined,
      signal: new AbortController().signal,
      now: () => "2026-12-09T12:00:00.000Z",
    },
  } as unknown as AssistantToolContext;
  const probe = async (urls: string[], refresh = false) =>
    (await probeJobSourcesTool.execute({ urls, refresh }, context)).data;
  return { context, sites, probe };
}

function leverJobs(board: string, generation: number) {
  return Array.from({ length: 11 }, (_, i) => ({
    id: String(i),
    text: `${board} role ${i}`,
    hostedUrl: `https://jobs.lever.co/${board}/${i}`,
    categories: { location: "Remote" },
    descriptionPlain: `${board} terms ${i} revision ${generation}`,
  }));
}

describe("job source research in one Assistant turn", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("compares every attached role without losing conflicting location evidence or reading unrelated jobs", async () => {
    const { context } = researchContext();
    context.session.context = {
      ...defaultContext(),
      focus: { kind: "job", id: "90", label: "Focused later" },
      mentions: [
        ...Array.from({ length: 24 }, (_, i) => ({
          kind: "job" as const,
          id: String(i + 1),
          label: "Role",
        })),
        { kind: "application", id: "91", label: "Application" },
        { kind: "job", id: "2", label: "Repeat" },
      ],
    };
    const read = vi.fn((_name: string, { id }: { id: number }) =>
      Promise.resolve(
        id === 3
          ? null
          : {
              id,
              company: "Example",
              title: "Role " + id,
              location: "Remote",
              url: "https://listing.test/" + id,
              description: "Details for " + id,
              workModes: ["remote"],
              fit: { limit: { kind: "eligibility_unconfirmed" } },
              facts: {
                listingLocation: "Argentina",
                listingCardText: "100% remote",
                employerPageLocation: {
                  pageUrl: "https://employer.test/jobs/" + id,
                  quote: "Remote across LATAM",
                },
              },
            },
      ),
    );
    Object.assign(context.ports, { readCommand: read });
    const result = await readJobLocationsTool.execute({}, context);
    expect(read).toHaveBeenCalledTimes(24);
    expect(read).toHaveBeenLastCalledWith("get_job", { id: 24 });
    const data = result.data as {
      jobs: { id: number; readPosting: { handle: string; cursor: number } }[];
      missing: number[];
    };
    expect(data.missing).toEqual([3]);
    expect(data.jobs).toHaveLength(23);
    const job = data.jobs.at(-1)!;
    expect(job).toMatchObject({
      id: 24,
      listingLocation: "Argentina",
      employerPageLocation: { quote: "Remote across LATAM" },
      savedLimit: { kind: "eligibility_unconfirmed" },
    });
    const { handle, cursor } = job.readPosting;
    expect(
      context.session.handles.read(handle, cursor, 1)?.items[0],
    ).toMatchObject({
      id: 24,
      description: "Details for 24",
      facts: { listingCardText: "100% remote" },
    });
    read.mockClear();
    await readJobLocationsTool.execute({ jobIds: [8, 8, 2] }, context);
    expect(read.mock.calls.map(([, q]) => q.id)).toEqual([8, 2]);
    read.mockClear();
    await readJobLocationsTool.execute({ jobIds: [] }, context);
    expect(read).not.toHaveBeenCalled();

    // Without explicit @mentions, read_job_locations reads ticked rows on screen
    // first, and falls back to focus when no rows are ticked.
    context.session.context = {
      ...defaultContext(),
      screen: "discovery",
      route: "/job-finder/discovery",
      focus: { kind: "job", id: "90", label: "Focused role" },
      mentions: [],
      list: {
        listKind: "jobs",
        selectedIds: ["11", "12"],
        displayedIds: ["11", "12", "90"],
        filteredIds: ["11", "12", "90"],
        totalFilteredCount: 3,
        filterSummary: null,
        campaignId: null,
      },
    };
    read.mockClear();
    await readJobLocationsTool.execute({}, context);
    expect(read.mock.calls.map(([, q]) => q.id)).toEqual([11, 12]);

    context.session.context = {
      ...context.session.context,
      list: {
        ...context.session.context.list!,
        selectedIds: [],
      },
    };
    read.mockClear();
    await readJobLocationsTool.execute({}, context);
    expect(read.mock.calls.map(([, q]) => q.id)).toEqual([90]);
  });

  it("shows all six boards before the paged previews and reads eleven requested boards with six fetches", async () => {
    const { context, probe, sites } = researchContext();
    const urls = [
      "constructor",
      "constructor-labs",
      "alpha",
      "beta",
      "gamma",
      "delta",
    ].map((slug) => `https://jobs.lever.co/${slug}`);
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const slug = new URL(
          input instanceof Request ? input.url : input,
        ).pathname
          .split("/")
          .at(-1)!;
        return Promise.resolve(jsonResponse(leverJobs(slug, 1)));
      });
    const response = await toConversationTool(probeJobSourcesTool, context, {
      activity: [],
      parts: [],
      endTurn: null,
      touched: [],
    }).execute(JSON.stringify({ urls }), {
      step: 0,
      signal: context.session.signal,
    });
    if (response.kind !== "ok") throw new Error("Expected a probe result");
    type Cursor = { handle: string; cursor: number; limit: number };
    const { preview, nextRead, chunks } = JSON.parse(
      response.content.split("\n")[1]!,
    ) as {
      preview: string;
      nextRead: Cursor;
      chunks: number;
    };
    const full = context.session.handles
      .read(nextRead.handle, 0, chunks)!
      .items.join("");
    const { boards } = JSON.parse(full) as {
      boards: { url: string; readJobs: Cursor }[];
    };
    expect(preview).toContain(JSON.stringify(boards));
    expect(boards.map((board) => board.url)).toEqual(urls);
    const site = {
      id: 42,
      url: urls[1]!,
      label: "Constructor Labs",
      enabled: false,
    };
    sites.push(site);
    const repeats = [urls[1]!, urls[0]!, ...urls.slice(2, 5)];
    expect(await probe(repeats)).toMatchObject({
      boards: repeats.map((url) => ({
        url,
        reusedThisTurn: true,
        readJobs: boards[urls.indexOf(url)]!.readJobs,
      })),
      results: repeats.map((url) => ({
        url,
        alreadyAdded: url === site.url,
        existing: url === site.url ? [site] : [],
      })),
    });
    for (const board of boards) {
      const read = async (cursor: Cursor) =>
        (await readResultTool.execute(cursor, context)).data as {
          items: { url: string; readPosting: Cursor }[];
          next: number | null;
        };
      const first = await read(board.readJobs);
      const last = await read({ ...board.readJobs, cursor: first.next! });
      expect([...first.items, ...last.items].map((job) => job.url)).toEqual(
        Array.from({ length: 11 }, (_, i) => `${board.url}/${i}`),
      );
      expect(await read(last.items[2]!.readPosting)).toMatchObject({
        items: [
          {
            url: `${board.url}/10`,
            description: `${board.url.split("/").at(-1)} terms 10 revision 1`,
          },
        ],
      });
    }
    expect(request).toHaveBeenCalledTimes(6);
  });

  it("pages only unmatched posting URLs and updates saved coverage without fetching or mutating earlier reads", async () => {
    const store = openJobStore(":memory:");
    try {
      const board = "https://jobs.lever.co/studio";
      const feed = Array.from({ length: 31 }, (_, i) => ({
        id: String(i),
        text: "Designer",
        hostedUrl: `${board}/${i}`,
        categories: { location: `City ${i}` },
        createdAt: Date.UTC(2026, 0, 31 - i),
        descriptionPlain: `Terms ${i}`,
      }));
      const request = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(jsonResponse(feed));
      const save = (i: number) =>
        store.saveFoundJobs({
          searchId: null,
          jobs: [
            {
              title: "Designer",
              company: "Studio",
              location: `City ${i}`,
              workModes: [],
              url: `https://other.test/jobs/${i}`,
              alternateUrls: [`${board}/${i}?utm_source=other`],
              applyUrl: null,
              sourceId: "other",
              sourceLabel: "Other board",
              sourceJobId: null,
              postedAt: null,
              salaryText: null,
              salaryMin: null,
              salaryMax: null,
              salaryCurrency: null,
              seniority: null,
              employmentType: null,
              summary: null,
              description: `Terms ${i}`,
            },
          ],
        }).ids[0]!;
      const ids = [...Array.from({ length: 9 }, (_, i) => i), 15].map(save);
      store.setStage([ids[0]!], "hidden");
      const { context, probe } = researchContext();
      context.ports.readCommand = createJobCommandRunner({
        store,
      }) as AssistantHostPorts["readCommand"];
      const lookup = vi.spyOn(store, "knownListingsByUrl");
      const writes = () => store.sql("SELECT total_changes() AS writes").get();
      const before = writes();
      type Cursor = { handle: string; cursor: number; limit: number };
      const read = async (cursor: Cursor) =>
        (await readResultTool.execute(cursor, context)).data as {
          items: { url: string; readPosting: Cursor }[];
          next: number | null;
        };
      const result = (await probe([board, board])) as {
        boards: { readJobs: Cursor; readUnsaved: Cursor }[];
      };
      expect(lookup).toHaveBeenCalledExactlyOnceWith(
        feed.map((row) => row.hostedUrl),
      );
      expect(writes()).toEqual(before);
      const original = result.boards[0]!;
      expect(result.boards[1]).toEqual(original);
      expect(original).toMatchObject({
        alreadyAdded: false,
        sampleJobCount: 31,
        coverage: { saved: 10, unsaved: 21, withoutUrl: 0 },
      });
      const all = await read({ ...original.readJobs, limit: 50 });
      expect(all.items.map((row) => row.url)).toEqual(
        feed.map((row) => row.hostedUrl),
      );
      expect(all.items[0]).toMatchObject({ savedJobId: ids[0] });
      expect(all.items[15]).toMatchObject({ savedJobId: ids[9] });
      const first = await read(original.readUnsaved);
      const last = await read({ ...original.readUnsaved, cursor: first.next! });
      expect(last.next).toBeNull();
      expect([...first.items, ...last.items].map((row) => row.url)).toEqual(
        feed.filter((_, i) => i >= 9 && i !== 15).map((row) => row.hostedUrl),
      );
      expect(first.items[0]).toMatchObject({
        title: "Designer",
        postedAt: "2026-01-22T00:00:00.000Z",
        location: "City 9",
      });
      expect(first.items[0]).not.toHaveProperty("description");
      expect(await read(last.items[0]!.readPosting)).toMatchObject({
        items: [
          {
            url: feed[30]!.hostedUrl,
            description: "Terms 30",
            savedJobId: null,
          },
        ],
      });

      const id = save(9);
      const afterSave = writes();
      const updated = (await probe([board])) as typeof result;
      expect(updated.boards[0]).toMatchObject({
        reusedThisTurn: true,
        coverage: { saved: 11, unsaved: 20, withoutUrl: 0 },
      });
      const current = updated.boards[0]!;
      expect((await read(current.readUnsaved)).items[0]?.url).toBe(
        feed[10]!.hostedUrl,
      );
      expect(
        (await read({ ...current.readJobs, cursor: 9 })).items[0],
      ).toMatchObject({ savedJobId: id });
      expect(await read(original.readUnsaved)).toEqual(first);
      expect(await probe([board])).toEqual(updated);
      expect(request).toHaveBeenCalledTimes(1);
      expect(lookup).toHaveBeenCalledTimes(3);
      expect(writes()).toEqual(afterSave);
    } finally {
      store.close();
    }
  });

  it("keeps records without a posting URL out of the unmatched list and preserves the published URL", async () => {
    const { context, probe } = researchContext();
    const board = "https://studio.test/careers/";
    const url = "https://studio.test/jobs/1?team=A#/role";
    const rows = [
      "",
      "   ",
      "javascript:void(0)",
      "../jobs/1?team=A#/role",
    ].map((value, i) => ({
      "@type": "JobPosting",
      title: `Role ${i}`,
      url: value,
    }));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      htmlResponse(
        `<script type="application/ld+json">${JSON.stringify(rows)}</script><a href="/other">Other link</a>`,
      ),
    );
    const calls = vi.spyOn(context.ports, "readCommand");
    expect(await probe([board])).toMatchObject({
      boards: [
        {
          sampleJobCount: 4,
          coverage: { saved: 0, unsaved: 1, withoutUrl: 3 },
        },
      ],
      results: [
        { sampleJobs: [{ url: null }, { url: null }, { url: null }, { url }] },
      ],
    });
    expect(calls).toHaveBeenLastCalledWith("saved_jobs_by_url", {
      urls: [url],
    });
  });

  it("shares concurrent board requests but refreshes on demand, on save and in the next turn", async () => {
    const { context, probe } = researchContext();
    const url = "https://jobs.lever.co/studio";
    let revision = 0;
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((target) => {
        const href =
          typeof target === "string"
            ? target
            : target instanceof URL
              ? target.href
              : target.url;
        return href.includes("api.lever.co")
          ? Promise.resolve(jsonResponse(leverJobs("studio", ++revision)))
          : Promise.resolve(htmlResponse("Studio Jobs"));
      });
    const [first, alias] = await Promise.all([
      probe([url]),
      probe([url + "?team=Design"]),
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(alias).toMatchObject({
      results: [{ canonicalUrl: url + "?team=Design" }],
    });
    const details = (data: unknown) => {
      const { readPosting } = (
        data as {
          results: {
            sampleJobs: {
              readPosting: { handle: string; cursor: number; limit: number };
            }[];
          }[];
        }
      ).results[0]!.sampleJobs[0]!;
      return context.session.handles.read(
        readPosting.handle,
        readPosting.cursor,
        readPosting.limit,
      )?.items;
    };
    const refreshed = await probe([url], true);
    expect(details(refreshed)).toMatchObject([
      { description: "studio terms 0 revision 2" },
    ]);
    expect(details(first)).toMatchObject([
      { description: "studio terms 0 revision 1" },
    ]);
    expect(details(await probe([url]))).toEqual(details(refreshed));
    const opening = url + "/0";
    const { selection: selected } = await readSourceOpenings({
      url,
      openingUrls: [opening],
    });
    expect(selected.get(opening)?.description).toBe(
      "studio terms 0 revision 3",
    );
    const next = researchContext(context.session.handles);
    expect(details(await next.probe([url]))).toMatchObject([
      { description: "studio terms 0 revision 4" },
    ]);
    // 4 feed reads (initial, refresh, save, next turn) + 1 board metadata read on save.
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("retries a failed refresh, a warning and a challenge while reusing clean HTML and empty feeds", async () => {
    const { probe } = researchContext();
    const url = "https://jobs.lever.co/studio";
    const page = "https://studio.test/careers";
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(new Response("Unavailable", { status: 404 }))
      .mockResolvedValueOnce(htmlResponse("Careers"))
      .mockResolvedValueOnce(jsonResponse([...leverJobs("studio", 2), {}]))
      .mockResolvedValueOnce(jsonResponse(leverJobs("studio", 3)))
      .mockResolvedValueOnce(htmlResponse("<title>Just a moment</title>"))
      .mockResolvedValueOnce(htmlResponse('<a href="/jobs">All openings</a>'));
    await probe([url]);
    expect(await probe([url])).toMatchObject({
      boards: [
        {
          reusedThisTurn: true,
          sampleJobCount: 0,
          coverage: { saved: 0, unsaved: 0, withoutUrl: 0 },
        },
      ],
    });
    expect(await probe([url], true)).toMatchObject({
      results: [{ evidence: "page", feed: { statusCode: 404 } }],
    });
    expect(await probe([url])).toMatchObject({
      results: [
        {
          feed: {
            warning:
              "1 job in this board's list could not be read and was skipped.",
          },
        },
      ],
    });
    expect(await probe([url])).toMatchObject({
      boards: [{ reusedThisTurn: false, sampleJobCount: 11 }],
    });
    expect(await probe([page])).toMatchObject({
      results: [{ antiBotDetected: true }],
    });
    await probe([page]);
    expect(await probe([page])).toMatchObject({
      boards: [
        {
          reusedThisTurn: true,
          sampleJobCount: null,
          coverage: null,
          readLinks: { cursor: 0 },
        },
      ],
    });
    expect(request).toHaveBeenCalledTimes(7);
  });
});

describe("probe_job_sources and batch_manage_job_sources", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("compares all sites over the requested window with matching sort, coverage and outcomes", async () => {
    const store = openJobStore(":memory:");
    try {
      const sites = createJobSitesStore(store);
      const { added } = sites.batchManage({
        action: "add",
        sources: ["Archive", "Current", "Idle"].map((label) => ({
          url: `https://${label}.test/jobs`,
          label,
          reason: "Design teams",
        })),
      });
      const [archive, current, idle] = added.map((row) => row.id) as [
        number,
        number,
        number,
      ];
      sites.update({ id: idle, enabled: false });
      const save = (sourceId: number, n: number) =>
        store.saveFoundJobs({
          searchId: null,
          jobs: [
            {
              title: `Designer ${n}`,
              company: "Example",
              location: "Remote",
              workModes: [],
              url: `https://example.test/jobs/${n}`,
              applyUrl: null,
              sourceJobId: null,
              sourceId: String(sourceId),
              sourceLabel: "Team",
              postedAt: null,
              salaryText: null,
              salaryMin: null,
              salaryMax: null,
              salaryCurrency: null,
              seniority: null,
              employmentType: null,
              summary: null,
              description: "Design and research",
            },
          ],
        }).ids[0]!;
      const old = save(archive, 1);
      const recent = save(current, 2);
      const queued = save(current, 3);
      store.setFit(
        [old, recent, queued].map((id) => ({
          id,
          score: id === queued ? 64 : 65,
          summary: "Assessment",
          reasons: [],
          gaps: [],
        })),
      );
      const now = Date.now();
      store
        .sql("UPDATE jobs SET found_at = ? WHERE id = ?")
        .run(now - 10 * 86_400_000, old);
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
        VALUES (?, 'autonomous_submit', 'submitted', ?, ?, ?),
               (?, 'autonomous_submit', 'queued', ?, ?, NULL),
               (?, 'autonomous_submit', 'needs_you', ?, ?, NULL)`,
        )
        .run(recent, now, now, now, queued, now, now, old, now, now);
      const run = createJobCommandRunner({ store });
      const commands = assistantCommandTools(JOB_COMMANDS, run, {
        group: "jobs",
      });
      const catalog = buildAssistantToolCatalog({
        commands,
        mode: "grouped",
        screen: "profile",
        browserAvailable: false,
      });
      const tool = catalog.find((entry) => entry.name === "list_site_yield")!;
      expect(tool.effect).toBe("read");
      const first = await tool.execute({ windowDays: 7, limit: 1 }, {
        session: { assertCurrent: () => undefined },
      } as unknown as AssistantToolContext);
      const page = JobSiteYieldPageSchema.parse(first.data);
      expect(page.total).toBe(3);
      expect(Date.parse(page.generatedAt) - Date.parse(page.since)).toBe(
        7 * 86_400_000,
      );
      expect(page.rows).toMatchObject([
        {
          id: current,
          addedReason: "Design teams",
          metrics: {
            jobsFound: 2,
            fit65Found: 1,
            applicationsStarted: 1,
            applicationsSubmitted: 1,
            submitRate: 1,
          },
        },
      ]);
      expect(page.nextCursor).toBeTruthy();
      const rest = await run("list_site_yield", {
        windowDays: 7,
        cursor: page.nextCursor,
      });
      expect(rest.rows).toMatchObject([
        {
          id: archive,
          metrics: {
            jobsFound: 0,
            fit65Found: 0,
            applicationsStarted: 1,
            applicationsSubmitted: 0,
          },
        },
        {
          id: idle,
          enabled: false,
          lastSearchedAt: null,
          metrics: { jobsFound: 0, applicationsStarted: 0, submitRate: null },
        },
      ]);
      expect(rest.nextCursor).toBeNull();
      const scoped = await run("list_site_yield", {
        siteIds: [archive, idle],
        filter: "enabled",
        text: "arch",
      });
      expect(scoped).toMatchObject({
        windowDays: 30,
        total: 1,
        rows: [{ id: archive, metrics: { fit65Found: 1 } }],
      });
      expect((await run("list_site_yield", { siteIds: [] })).rows).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("keeps feed failures separate from the page and preserves remote hiring locations and posting links", async () => {
    const url = "https://boards.greenhouse.io/example";
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Network error"))
      .mockResolvedValueOnce(
        htmlResponse(
          `<script type="application/ld+json">${JSON.stringify({
            "@type": "ItemList",
            itemListElement: [
              {
                item: {
                  "@type": "JobPosting",
                  title: "Designer",
                  jobLocationType: "TELECOMMUTE",
                  applicantLocationRequirements: [
                    { name: "Austria" },
                    { name: "Hungary" },
                  ],
                  hiringOrganization: { name: "Team" },
                  url: "https://example.test/jobs/1",
                },
              },
            ],
          })}</script>`,
        ),
      )
      .mockResolvedValueOnce(new Response("bad JSON"))
      .mockResolvedValueOnce(htmlResponse("Denied", { status: 403 }));
    const [working] = await probeJobSources({
      urls: [url],
      existingSiteUrls: [],
    });
    expect(working?.feed?.warning).toBeTypeOf("string");
    expect(working).toMatchObject({
      evidence: "page",
      feed: { statusCode: null },
      statusCode: 200,
      sampleJobCount: 1,
      sampleJobs: [
        {
          title: "Designer",
          location: "Remote (Austria, Hungary)",
          company: "Team",
          url: "https://example.test/jobs/1",
        },
      ],
    });
    const [blocked] = await probeJobSources({
      urls: [url],
      existingSiteUrls: [],
    });
    expect(blocked?.feed?.warning).toBeTypeOf("string");
    expect(blocked).toMatchObject({
      evidence: "page",
      feed: { statusCode: 200 },
      statusCode: 403,
      sampleJobCount: null,
    });
    for (const payload of [{ error: "Unavailable" }, { jobs: [{}] }]) {
      vi.mocked(fetch)
        .mockResolvedValueOnce(jsonResponse(payload))
        .mockResolvedValueOnce(htmlResponse("Careers"));
      const [unknown] = await probeJobSources({
        urls: [url],
        existingSiteUrls: [],
      });
      expect(unknown?.feed?.warning).toBeTypeOf("string");
      expect(unknown).toMatchObject({
        evidence: "page",
        sampleJobCount: null,
      });
    }
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ jobs: [] }));
    const [empty] = await probeJobSources({
      urls: [url],
      existingSiteUrls: [],
    });
    expect(empty).toMatchObject({
      evidence: "feed",
      feed: { warning: null },
      sampleJobCount: 0,
    });
  });

  it("reads late visible cards beside published records without counting links as jobs", async () => {
    const final = "https://team.test/departments/";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      htmlResponse(
        `<style>${" ".repeat(300_000)}</style>
        <script type="application/ld+json">{"@type":"JobPosting","title":"Designer","url":"../jobs/1","datePosted":"2026-12-03"}</script>
        <article><h2><a href="../jobs/1">Designer</a></h2>Remote within Austria</article>
        <article><h2><a href="../jobs/2">R&amp;D Engineer</a></h2>
        <p class="company">Studio</p><p class="location">Vienna</p>
        <time datetime="2026-12-08">Tuesday</time>
        <a href="../jobs/2">Read more</a></article>
        <script src="/cdn-cgi/challenge-platform/example"></script>`,
        { url: final },
      ),
    );
    const [result] = await probeJobSources({
      urls: ["https://careers.test/"],
      existingSiteUrls: [final],
    });
    expect(result?.sampleJobs[0]?.pageContext).toContain(
      "Remote within Austria",
    );
    expect(result).toMatchObject({
      canonicalUrl: final,
      alreadyAdded: true,
      evidence: "page",
      htmlTruncated: false,
      antiBotDetected: true,
      sampleJobCount: 1,
      sampleJobs: [
        {
          title: "Designer",
          postedAt: "2026-12-03",
          url: "https://team.test/jobs/1",
        },
      ],
      pageLinks: [
        {
          kind: "inventory_card",
          label: "R&D Engineer",
          companyHint: "Studio",
          locationHint: "Vienna",
          postedAt: "2026-12-08T00:00:00.000Z",
          url: "https://team.test/jobs/2",
        },
      ],
    });
  });

  it("reports observed provider postings and embedded boards without probing them or relabeling the source", async () => {
    const board = "https://boards.greenhouse.io/embed/job_board?for=studio";
    const posting = "https://jobs.ashbyhq.com/studio/abc";
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      htmlResponse(`<main>
        <a href="/about">About us</a>
        <iframe src="${board}" title="Our board"></iframe>
        <a href="${posting}">Research Associate</a>
        <a href="${posting}">View</a>
        <a href="/open">View open jobs</a>
        <div hidden><a href="/stale">View all jobs</a></div>
        <nav><a href="https://jobs.lever.co/studio">Join us</a></nav>
        <a href="javascript:void(0)">Script</a>
        <a href="https://user:pass@example.test/">Private</a>
        <a href="#team">Team</a>
      </main>`),
    );
    const [result] = await probeJobSources({
      urls: ["https://example.test/careers"],
      existingSiteUrls: [board, posting],
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      alreadyAdded: false,
      detectedProvider: null,
      sampleJobCount: null,
      sampleJobs: [],
    });
    expect(result?.pageLinks).toHaveLength(5);
    expect(
      result?.pageLinks?.find((link) => link.label === "Join us"),
    ).toMatchObject({
      url: "https://jobs.lever.co/studio",
      providerTarget: "board",
    });
    expect(result?.pageLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "iframe",
          providerTarget: "board",
          label: "Our board",
          url: board,
        }),
        expect.objectContaining({
          kind: "link",
          providerTarget: "posting",
          label: "Research Associate",
          url: posting,
        }),
        expect.objectContaining({
          kind: "portal",
          url: "https://example.test/open",
        }),
        expect.objectContaining({ kind: "link", label: "About us" }),
      ]),
    );
  });

  it("keeps a standalone detail action with its heading and location, separate from adjacent team links", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      htmlResponse(`
      <section>
        <select><option>Designer</option><option>Writer</option></select>
        <div><h2>Designer</h2><div>
          <div><ul><li>Location <span>Vienna</span></li></ul>
            <div><h3>Summary</h3><span><a href="./design">Read more</a></span></div>
          </div>
          <div><a href="/team">Meet the team</a></div>
        </div></div>
      </section>`),
    );
    const [result] = await probeJobSources({
      urls: ["https://studio.test/careers/"],
      existingSiteUrls: [],
    });
    expect(result?.pageControls).toEqual(["Designer", "Writer"]);
    expect(result?.sampleJobCount).toBeNull();
    const detail = result?.pageLinks?.find(
      (item) => item.url === "https://studio.test/careers/design",
    );
    expect(detail?.label).toBe("Read more");
    expect(detail?.context).toContain("Designer");
    expect(detail?.context).toContain("Vienna");
    expect(detail?.context).not.toContain("Meet the team");
  });

  it("keeps ordinary link rows and controls available through read_result, including on a failed-feed fallback", async () => {
    const url = "https://jobs.lever.co/studio";
    const rows = Array.from(
      { length: 12 },
      (_, i) =>
        `<div><a href="/role/${i}">Role ${i}</a><span>City ${i} • ${i} days ago</span></div>`,
    );
    const options = Array.from(
      { length: 12 },
      (_, i) => `<option>Team ${i}</option>`,
    );
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Unavailable", { status: 404 }))
      .mockResolvedValueOnce(
        htmlResponse(`<main><select>${options.join("")}</select>
        <section>${rows.join("")}</section><button>See all</button></main>`),
      );
    const handles = createHandleStore("links");
    const probe = await probeJobSourcesTool.execute({ urls: [url] }, {
      ports: {
        readCommand: () => Promise.resolve({ rows: [], nextCursor: null }),
      },
      session: {
        handles,
        assertCurrent: () => undefined,
        signal: new AbortController().signal,
      },
    } as unknown as AssistantToolContext);
    expect(probe.data).toMatchObject({
      results: [
        {
          evidence: "page",
          feed: { statusCode: 404 },
          sampleJobCount: null,
          sampleJobs: [],
          nextRead: null,
        },
      ],
    });
    type Cursor = { handle: string; cursor: number; limit: number };
    const { nextLinks, nextControls, pageLinks, feed } = (
      probe.data as {
        results: {
          nextLinks: Cursor;
          nextControls: Cursor;
          pageLinks: unknown[];
          feed: { warning: string | null };
        }[];
      }
    ).results[0]!;
    expect(feed.warning).toBeTruthy();
    expect(pageLinks[0]).toMatchObject({
      kind: "link",
      label: "Role 0",
      context: "Role 0 City 0 • 0 days ago",
      url: "https://jobs.lever.co/role/0",
    });
    const read = ({ handle, cursor, limit }: Cursor) =>
      handles.read(handle, cursor, limit)?.items;
    expect(read(nextLinks)).toMatchObject(
      [8, 9, 10, 11].map((i) => ({
        label: `Role ${i}`,
        context: `Role ${i} City ${i} • ${i} days ago`,
      })),
    );
    expect(read(nextControls)).toEqual([
      "Team 8",
      "Team 9",
      "Team 10",
      "Team 11",
      "See all",
    ]);
  });

  it("finds a disabled site beyond 50 pages and returns the actual saved target with the redirect", async () => {
    const final = "https://example.test/board";
    const site = { id: 51, url: final, label: "Team", enabled: false };
    const readCommand = vi.fn(
      (name: string, { cursor }: { cursor: string | null }) => {
        if (name === "saved_jobs_by_url")
          return Promise.resolve([
            { url: "https://example.test/jobs/1", id: 12 },
          ]);
        const index = Number(cursor ?? 0);
        return Promise.resolve(
          index < 50
            ? {
                rows: [
                  {
                    ...site,
                    id: index + 1,
                    url: `https://example.test/${index}`,
                  },
                ],
                nextCursor: String(index + 1),
              }
            : { rows: [site], nextCursor: null },
        );
      },
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      htmlResponse(
        '<script type="application/ld+json">{"@type":"JobPosting","title":"Designer","url":"./jobs/1"}</script>',
        { url: final },
      ),
    );
    const probe = await probeJobSourcesTool.execute(
      { urls: ["https://careers.example.test/"] },
      {
        ports: { readCommand },
        session: {
          handles: createHandleStore("match"),
          assertCurrent: () => undefined,
          signal: new AbortController().signal,
        },
      } as unknown as AssistantToolContext,
    );
    expect(readCommand).toHaveBeenCalledTimes(52);
    expect(readCommand).toHaveBeenLastCalledWith("saved_jobs_by_url", {
      urls: ["https://example.test/jobs/1"],
    });
    expect(probe.data).toMatchObject({
      boards: [
        {
          alreadyAdded: true,
          existing: [site],
          coverage: { saved: 1, unsaved: 0, withoutUrl: 0 },
          readUnsaved: undefined,
        },
      ],
      results: [
        {
          alreadyAdded: true,
          existing: [site],
          sampleJobs: [
            {
              title: "Designer",
              url: "https://example.test/jobs/1",
              savedJobId: 12,
            },
          ],
        },
      ],
    });
  });

  it("keeps distinct regions and filtered pages on one provider, with all listings available by handle", async () => {
    const urls = [
      "https://jobs.eu.lever.co/team",
      "https://jobs.lever.co/team?location=Vienna",
      "https://www.linkedin.com/jobs/search/?keywords=designer",
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      Promise.resolve(
        (typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url
        ).includes("lever.co")
          ? jsonResponse(
              Array.from({ length: 11 }, (_, i) => ({
                id: String(i),
                text: `Designer ${i}`,
                hostedUrl: `https://jobs.lever.co/team/${i}`,
                categories: { location: `City ${i}` },
                descriptionPlain: `Design team. Must live in City ${i}.`,
              })),
            )
          : htmlResponse("Search"),
      ),
    );
    const store = openJobStore(":memory:");
    try {
      const sites = createJobSitesStore(store);
      sites.add({
        text: "https://jobs.lever.co/team\nhttps://www.linkedin.com/jobs/search/?keywords=developer",
      });
      const handles = createHandleStore("sources");
      const context = {
        ports: {
          readCommand: createJobCommandRunner({ store }),
          batchManageJobSources: (
            input: Parameters<typeof sites.batchManage>[0],
          ) => ({ ...sites.batchManage(input), ...sites.takeUndo() }),
          publishWorkspaceUpdate: vi.fn(),
        },
        session: {
          assertCurrent: () => undefined,
          signal: new AbortController().signal,
          handles,
          recordChange: vi
            .fn()
            .mockResolvedValue({ receipt: { id: "receipt" } }),
        },
      } as unknown as AssistantToolContext;
      const probe = await probeJobSourcesTool.execute({ urls }, context);
      expect(probe.data).toMatchObject({
        results: urls.map((url) => ({ url, alreadyAdded: false })),
      });
      const { nextRead } = (
        probe.data as {
          results: {
            nextRead: { handle: string; cursor: number; limit: number };
          }[];
        }
      ).results[0]!;
      const page = handles.read(
        nextRead.handle,
        nextRead.cursor,
        nextRead.limit,
      )?.items;
      const sample = page?.[1] as {
        readPosting: { handle: string; cursor: number; limit: number };
      };
      expect(sample).not.toHaveProperty("description");
      const detail = sample.readPosting;
      expect(detail.limit).toBe(1);
      expect(
        handles.read(detail.handle, detail.cursor, detail.limit)?.items,
      ).toMatchObject([
        {
          title: "Designer 9",
          location: "City 9",
          url: "https://jobs.lever.co/team/9",
          description: "Design team. Must live in City 9.",
        },
      ]);
      expect(
        handles.read(nextRead.handle, nextRead.cursor, nextRead.limit)?.items,
      ).toMatchObject(
        [8, 9, 10].map((i) => ({
          title: `Designer ${i}`,
          location: `City ${i}`,
        })),
      );
      const sources = [
        ...urls,
        ...Array.from(
          { length: 51 },
          (_, i) => `https://example.test/team/${i}`,
        ),
      ].map((url) => ({ url, label: "x".repeat(300) }));
      expect(
        probeJobSourcesTool.input.parse({ urls: sources.map(({ url }) => url) })
          .urls,
      ).toHaveLength(sources.length);
      const batch = await batchManageJobSourcesTool.execute(
        batchManageJobSourcesTool.input.parse({ action: "add", sources }),
        context,
      );
      expect(AssistantMessagePartSchema.parse(batch.parts?.[0])).toMatchObject({
        type: "added_sources",
        receiptId: "receipt",
      });
      expect(sites.counts().all).toBe(sources.length + 2);
    } finally {
      store.close();
    }
  });

  it("probes Greenhouse, Ashby, Lever (US & EU), generic careers pages, 404s, anti-bot walls, redirects, and already-added URLs concurrently", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;

        if (
          url ===
          "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"
        ) {
          return Promise.resolve(
            jsonResponse({
              jobs: [
                {
                  id: 101,
                  title: "Staff TypeScript Engineer",
                  absolute_url: "https://boards.greenhouse.io/acme/jobs/101",
                  location: { name: "Remote - Europe" },
                  content: "<p>Build distributed systems.</p>",
                },
                {
                  id: 102,
                  title: "AI Platform Engineer",
                  absolute_url: "https://boards.greenhouse.io/acme/jobs/102",
                  location: { name: "Berlin, Germany" },
                  content: "<p>LLM tooling.</p>",
                },
              ],
            }),
          );
        }
        if (url === "https://api.ashbyhq.com/posting-api/job-board/linear") {
          return Promise.resolve(
            jsonResponse({
              jobs: [
                {
                  id: "ash-1",
                  title: "Product Engineer",
                  jobUrl: "https://jobs.ashbyhq.com/linear/ash-1",
                  location: "Remote",
                  descriptionPlain: "Craft fast software.",
                },
              ],
            }),
          );
        }
        if (url === "https://api.lever.co/v0/postings/vercel?mode=json") {
          return Promise.resolve(
            jsonResponse([
              {
                id: "lev-1",
                text: "Frontend Infrastructure Engineer",
                hostedUrl: "https://jobs.lever.co/vercel/lev-1",
                categories: { location: "Remote - US / EU" },
                descriptionPlain: "Next.js runtime.",
              },
            ]),
          );
        }
        if (url === "https://api.eu.lever.co/v0/postings/euroco?mode=json") {
          return Promise.resolve(
            jsonResponse([
              {
                id: "lev-eu-1",
                text: "Senior Backend Engineer",
                hostedUrl: "https://jobs.eu.lever.co/euroco/lev-eu-1",
                categories: { location: "Munich, Germany" },
                descriptionPlain: "EU data platform.",
              },
            ]),
          );
        }
        if (
          url ===
          "https://boards-api.greenhouse.io/v1/boards/deadco/jobs?content=true"
        ) {
          return Promise.resolve(new Response("Not found", { status: 404 }));
        }
        if (url === "https://careers.redirect-to-gh.test/jobs") {
          return Promise.resolve(
            htmlResponse("<html><title>Redirected</title></html>", {
              status: 200,
              url: "https://boards.greenhouse.io/acme",
            }),
          );
        }
        if (url === "https://careers.jsonld.test/jobs") {
          return Promise.resolve(
            htmlResponse(
              `<html><head><title>Careers</title><script type="application/ld+json">${JSON.stringify(
                [
                  {
                    "@type": "JobPosting",
                    title: "Full-Stack AI Engineer",
                    jobLocationType: "TELECOMMUTE",
                    applicantLocationRequirements: { name: "Europe" },
                  },
                  {
                    "@type": "JobPosting",
                    title: "Design Engineer",
                    jobLocation: {
                      address: {
                        addressLocality: "Pristina",
                        addressCountry: "XK",
                      },
                    },
                  },
                ],
              )}</script></head><body>Open roles</body></html>`,
              { status: 200, url },
            ),
          );
        }
        if (url === "https://careers.plain-spa.test/openings") {
          return Promise.resolve(
            htmlResponse(
              "<html><head><title>Openings</title></head><body><div id='app'></div></body></html>",
              { status: 200, url },
            ),
          );
        }
        if (url === "https://blocked-board.test/jobs") {
          return Promise.resolve(
            htmlResponse(
              "<html><head><title>Just a moment...</title></head><body><script src='/cdn-cgi/challenge-platform/h/b/orchestrate'></script></body></html>",
              {
                status: 403,
                headers: { "cf-mitigated": "challenge" },
                url,
              },
            ),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      });

    const results = await probeJobSources({
      urls: [
        "https://boards.greenhouse.io/acme",
        "https://jobs.ashbyhq.com/linear",
        "https://jobs.lever.co/vercel",
        "https://jobs.eu.lever.co/euroco",
        "https://boards.greenhouse.io/deadco",
        "https://careers.redirect-to-gh.test/jobs",
        "https://careers.jsonld.test/jobs",
        "https://careers.plain-spa.test/openings",
        "https://blocked-board.test/jobs",
        "not a valid url",
      ],
      existingSiteUrls: ["https://jobs.ashbyhq.com/linear/"],
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(results).toHaveLength(10);

    // Greenhouse live board
    expect(results[0]).toMatchObject({
      evidence: "feed",
      sampleJobs: [
        {
          title: "Staff TypeScript Engineer",
          location: "Remote - Europe",
          url: "https://boards.greenhouse.io/acme/jobs/101",
        },
        { title: "AI Platform Engineer", location: "Berlin, Germany" },
      ],
      url: "https://boards.greenhouse.io/acme",
      canonicalUrl: "https://boards.greenhouse.io/acme",
      reachable: true,
      statusCode: 200,
      detectedProvider: "greenhouse",
      sampleJobCount: 2,
      sampleTitles: ["Staff TypeScript Engineer", "AI Platform Engineer"],
      sampleLocations: ["Remote - Europe", "Berlin, Germany"],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded: false,
      error: null,
    });

    // Ashby live board + alreadyAdded trailing-slash match
    expect(results[1]).toMatchObject({
      detectedProvider: "ashby",
      reachable: true,
      statusCode: 200,
      sampleJobCount: 1,
      sampleTitles: ["Product Engineer"],
      sampleLocations: ["Remote"],
      alreadyAdded: true,
      antiBotDetected: false,
      error: null,
    });

    // Lever US & EU
    expect(results[2]).toMatchObject({
      detectedProvider: "lever",
      reachable: true,
      sampleJobCount: 1,
      sampleTitles: ["Frontend Infrastructure Engineer"],
    });
    expect(results[3]).toMatchObject({
      detectedProvider: "lever",
      reachable: true,
      sampleJobCount: 1,
      sampleTitles: ["Senior Backend Engineer"],
      sampleLocations: ["Munich, Germany"],
    });

    // Dead 404 ATS board
    expect(results[4]).toMatchObject({
      detectedProvider: "greenhouse",
      reachable: false,
      statusCode: 404,
      sampleJobCount: null,
      sampleTitles: [],
      alreadyAdded: false,
    });
    expect(results[4]?.error).toBeTruthy();

    // Generic careers URL redirecting to Greenhouse board resolves ATS feed!
    expect(results[5]).toMatchObject({
      url: "https://careers.redirect-to-gh.test/jobs",
      canonicalUrl: "https://boards.greenhouse.io/acme",
      reachable: true,
      statusCode: 200,
      detectedProvider: "greenhouse",
      sampleJobCount: 2,
    });

    // Generic careers page with JSON-LD JobPostings
    expect(results[6]).toMatchObject({
      detectedProvider: null,
      reachable: true,
      statusCode: 200,
      sampleJobCount: 2,
      sampleTitles: ["Full-Stack AI Engineer", "Design Engineer"],
      sampleLocations: ["Remote (Europe)", "Pristina, XK"],
      antiBotDetected: false,
      error: null,
    });

    // Generic SPA careers page without JSON-LD reports null (unknown), never false 0
    expect(results[7]).toMatchObject({
      detectedProvider: null,
      reachable: true,
      statusCode: 200,
      sampleJobCount: null,
      sampleTitles: [],
      antiBotDetected: false,
      error: null,
    });

    // Anti-bot challenge page reports factual antiBotDetected: true and reason
    expect(results[8]).toMatchObject({
      reachable: false,
      statusCode: 403,
      antiBotDetected: true,
      antiBotReason: "header:cf-mitigated",
    });
    expect(results[8]?.error).toContain("anti-bot");

    // Malformed URL returns clean error without failing the batch
    expect(results[9]).toMatchObject({
      url: "not a valid url",
      canonicalUrl: null,
      reachable: false,
      statusCode: null,
      error: "Invalid public http or https URL.",
    });
  });

  it("carries probed provider/sampleJobCount into batch_manage_job_sources card and syncs Undo through AssistantSessionHost", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (
        url ===
        "https://boards-api.greenhouse.io/v1/boards/synthco/jobs?content=true"
      ) {
        return Promise.resolve(
          jsonResponse({
            jobs: [
              {
                id: 1,
                title: "TypeScript Engineer",
                absolute_url: "https://boards.greenhouse.io/synthco/jobs/1",
                location: { name: "Remote" },
              },
              {
                id: 2,
                title: "AI Systems Engineer",
                absolute_url: "https://boards.greenhouse.io/synthco/jobs/2",
                location: { name: "Berlin" },
              },
            ],
          }),
        );
      }
      return Promise.resolve(
        htmlResponse(
          "<html><head><title>Careers</title></head><body>Jobs</body></html>",
          {
            status: 200,
            url,
          },
        ),
      );
    });

    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://already.example.test/jobs" });

    const harness = createProfileServiceHarness();
    const repository = createAssistantRepository({ filePath: ":memory:" });
    const runJobCommand = createJobCommandRunner({ store });
    const jobCommands = assistantCommandTools(JOB_COMMANDS, runJobCommand, {
      group: "jobs",
    });
    const ports: AssistantHostPorts = {
      ...assistantTestReads(harness.service),
      readCommand: async (name, input) => {
        if (
          name === "list_sites" ||
          name === "get_site" ||
          name === "saved_jobs_by_url"
        ) {
          return (await runJobCommand(name as JobCommandName, input)) as never;
        }
        return assistantTestReads(harness.service).readCommand(name, input);
      },
      commands: jobCommands,
      batchManageJobSources: (input) => {
        const result = sites.batchManage(input);
        return Promise.resolve({ ...result, ...sites.takeUndo() });
      },
      checkSource: () => Promise.resolve(),
      listDocuments: () => Promise.resolve([]),
      readDocumentText: () => Promise.resolve(null),
      loadDocumentFile: () =>
        Promise.resolve({
          name: "x",
          mimeType: "text/plain",
          bytes: new Uint8Array(),
        }),
      importResumeDocument: () => Promise.resolve(),
      publishWorkspaceUpdate: () => undefined,
    };

    const events: AssistantEvent[] = [];
    let step = 0;
    const modelHandle = createScriptedAssistantModelHandle();
    const scriptedHandle: typeof modelHandle = {
      ...modelHandle,
      createModel: () => ({
        chatWithTools: () => {
          step += 1;
          if (step === 1) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_load",
                  type: "function" as const,
                  function: {
                    name: "load_tools",
                    arguments: JSON.stringify({
                      groups: [],
                      names: ["probe_job_sources", "batch_manage_job_sources"],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          if (step === 2) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_probe",
                  type: "function" as const,
                  function: {
                    name: "probe_job_sources",
                    arguments: JSON.stringify({
                      urls: [
                        "https://boards.greenhouse.io/synthco",
                        "https://careers.regional.test/jobs",
                        "https://already.example.test/jobs",
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          if (step === 3) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_batch_add",
                  type: "function" as const,
                  function: {
                    name: "batch_manage_job_sources",
                    arguments: JSON.stringify({
                      action: "add",
                      requestSummary: "Remote TypeScript and regional boards",
                      sources: [
                        {
                          url: "https://boards.greenhouse.io/synthco",
                          label: "SynthCo",
                          reason: "2 live TypeScript/AI roles",
                          region: "Remote / Berlin",
                        },
                        {
                          url: "https://careers.regional.test/jobs",
                          label: "Regional Careers",
                          reason: "Local board",
                          region: "Regional",
                        },
                        {
                          url: "https://already.example.test/jobs",
                          label: "Already Added",
                        },
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          return Promise.resolve({
            content:
              "Added SynthCo and Regional Careers to your Job sites, and skipped Already Added.",
            finishReason: "stop" as const,
          });
        },
      }),
    };

    const host = new AssistantSessionHost({
      repository,
      service: harness.service,
      ports,
      resolveModel: () => ({ kind: "ready", handle: scriptedHandle }),
      publish: (event) => events.push(event),
      log: () => undefined,
    });

    try {
      const sent = await host.sendMessage({
        conversationId: null,
        clientMessageId: "client_1",
        text: "Find remote TypeScript/AI boards and regional boards and add them",
        context: defaultContext(),
      });

      const deadline = Date.now() + 5_000;
      let reply = null;
      while (Date.now() < deadline) {
        const view = await host.readConversation({
          conversationId: sent.conversationId,
        });
        const assistantMessage = view.messages.find(
          (message) => message.role === "assistant",
        );
        if (assistantMessage && !view.activeTurn) {
          reply = assistantMessage;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }

      expect(reply).toBeTruthy();
      if (!reply) throw new Error("Expected assistant reply");
      const card = reply.parts.find((part) => part.type === "added_sources");
      expect(card, JSON.stringify(reply.parts)).toBeDefined();
      expect(card?.type).toBe("added_sources");
      if (card?.type !== "added_sources")
        throw new Error("Expected added_sources");

      expect(card.status).toBe("applied");
      expect(card.receiptId).toBeTruthy();
      expect(card.added).toHaveLength(2);
      expect(card.added[0]).toMatchObject({
        label: "SynthCo",
        url: "https://boards.greenhouse.io/synthco",
        detectedProvider: "greenhouse",
        sampleJobCount: 2,
        region: "Remote / Berlin",
      });
      expect(card.added[1]).toMatchObject({
        label: "Regional Careers",
        url: "https://careers.regional.test/jobs",
        detectedProvider: null,
        sampleJobCount: null,
      });
      expect(card.skippedDuplicates).toHaveLength(1);
      expect(sites.counts().all).toBe(3);

      // 1-click Undo batch deletes both added sites and syncs the persisted card to "undone".
      const undoOutcome = await host.undoChange(
        sent.conversationId,
        card.receiptId!,
      );
      expect(undoOutcome.receipt.status).toBe("undone");
      expect(undoOutcome.message).toBe(
        'Undid "Added 2 job sites; skipped 1 duplicate".',
      );
      expect(sites.counts().all).toBe(1);
      expect(sites.list().rows[0]?.url).toBe(
        "https://already.example.test/jobs",
      );

      const afterView = await host.readConversation({
        conversationId: sent.conversationId,
      });
      const updatedReply = afterView.messages.find(
        (message) => message.id === reply.id,
      );
      const updatedCard = updatedReply?.parts.find(
        (part) => part.type === "added_sources",
      );
      expect(
        updatedCard?.type === "added_sources" ? updatedCard.status : null,
      ).toBe("undone");
    } finally {
      await host.shutdown();
      store.close();
    }
  });

  it("validates batch_manage_job_sources inputs and supports direct batch remove", async () => {
    expect(
      batchManageJobSourcesTool.input.safeParse({ action: "add", sources: [] })
        .success,
    ).toBe(false);
    expect(
      batchManageJobSourcesTool.input.safeParse({
        action: "remove",
        sources: [],
      }).success,
    ).toBe(false);
    expect(
      batchManageJobSourcesTool.input.safeParse({
        action: "remove",
        batchId: "batch_1",
      }).success,
    ).toBe(true);

    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    try {
      const added = sites.batchManage({
        action: "add",
        batchId: "batch_42",
        sources: [{ url: "https://jobs.ashbyhq.com/synth", label: "Synth" }],
      });
      expect(added.added).toHaveLength(1);

      const recordChange = vi.fn().mockResolvedValue({
        receipt: { id: "receipt_rm_1" },
        part: {
          type: "change",
          receiptId: "receipt_rm_1",
          target: "app_command",
          targetId: "batch_42",
          summary: "Removed 1 job site. Saved jobs remain.",
          fields: ["Removed Synth"],
          preview: [],
          status: "applied",
          unsaved: false,
        },
      });
      const fakeContext = {
        ports: {
          batchManageJobSources: (
            input: Parameters<typeof sites.batchManage>[0],
          ) => {
            const res = sites.batchManage(input);
            return Promise.resolve({ ...res, ...sites.takeUndo() });
          },
          publishWorkspaceUpdate: vi.fn(),
        },
        session: {
          conversationId: "conv_rm",
          assertCurrent: () => undefined,
          createId: (prefix: string) => `${prefix}_1`,
          recordChange,
        },
      } as unknown as AssistantToolContext;

      const parsed = batchManageJobSourcesTool.input.parse({
        action: "remove",
        batchId: "batch_42",
      });
      const result = await batchManageJobSourcesTool.execute(
        parsed,
        fakeContext,
      );
      expect(result.data).toMatchObject({
        batchId: "batch_42",
        added: [],
        skippedDuplicates: [],
        removed: [{ label: "Synth", url: "https://jobs.ashbyhq.com/synth" }],
      });
      expect(recordChange).toHaveBeenCalledOnce();
      expect(sites.counts().all).toBe(0);
    } finally {
      store.close();
    }
  });

  it("wires probe_job_sources and batch_manage_job_sources into the assistant catalog and system prompt", async () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("strictly user-initiated");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "recommend sites alone is read-only",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("Add sites only when asked");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("list_site_yield");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("probe_job_sources");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("readUnsaved");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("same vacancy");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("batch_manage_job_sources");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("read_profile");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("403, 429 or anti-bot");

    expect(probeJobSourcesTool.group).toBe("jobs");
    expect(probeJobSourcesTool.effect).toBe("read");
    expect(batchManageJobSourcesTool.group).toBe("jobs");

    const flatNames = buildAssistantToolCatalog({
      mode: "flat",
      browserAvailable: true,
    }).map((tool) => tool.name);
    expect(flatNames).toEqual(
      expect.arrayContaining(["probe_job_sources", "batch_manage_job_sources"]),
    );

    const loaded: string[] = [];
    const grouped = buildAssistantToolCatalog({
      mode: "grouped",
      browserAvailable: true,
      screen: "profile",
      onLoadToolNames: (names) => loaded.push(...names),
    });
    const loader = grouped.find((tool) => tool.name === "load_tools")!;
    await loader.execute(
      {
        groups: [],
        names: ["probe_job_sources", "batch_manage_job_sources"],
      },
      {} as never,
    );
    expect(loaded).toEqual(["probe_job_sources", "batch_manage_job_sources"]);
  });

  it("dedupes ATS host aliases and cleanly handles Undo batch after per-row removal or user rename", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (
        url ===
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"
      ) {
        return Promise.resolve(jsonResponse({ jobs: [] }));
      }
      return Promise.resolve(htmlResponse("<html><body>Careers</body></html>"));
    });

    // ATS host alias (boards.greenhouse.io/acme vs job-boards.greenhouse.io/Acme)
    // is detected as alreadyAdded during probe.
    const aliasProbe = await probeJobSources({
      urls: ["https://job-boards.greenhouse.io/Acme/?utm_source=google"],
      existingSiteUrls: ["https://boards.greenhouse.io/acme"],
    });
    expect(aliasProbe[0]?.alreadyAdded).toBe(true);

    // End-to-end Undo batch after removing one row individually:
    // status becomes "undone" with zero false conflict message.
    const harness = createProfileServiceHarness();
    const repository = createAssistantRepository({ filePath: ":memory:" });
    const store = openJobStore(":memory:");
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://boards.greenhouse.io/acme" });
    const runCommand = createJobCommandRunner({ store });
    const commands = assistantCommandTools(JOB_COMMANDS, runCommand, {
      group: "jobs",
    });

    const ports: AssistantHostPorts = {
      ...assistantTestReads(harness.service),
      commands,
      readCommand: async (name, input) => {
        if (name === "list_sites" || name === "get_site") {
          return (await runCommand(name as JobCommandName, input)) as never;
        }
        return assistantTestReads(harness.service).readCommand(name, input);
      },
      batchManageJobSources: (input) => {
        const res = sites.batchManage(input);
        return Promise.resolve({ ...res, ...sites.takeUndo() });
      },
      checkSource: () => Promise.resolve(),
      listDocuments: () => Promise.resolve([]),
      readDocumentText: () => Promise.resolve(null),
      loadDocumentFile: () =>
        Promise.resolve({
          name: "x",
          mimeType: "text/plain",
          bytes: new Uint8Array(),
        }),
      importResumeDocument: () => Promise.resolve(),
      publishWorkspaceUpdate: () => undefined,
    };

    let turn = 0;
    const baseHandle = createScriptedAssistantModelHandle();
    const scriptedHandle: typeof baseHandle = {
      ...baseHandle,
      createModel: () => ({
        chatWithTools: () => {
          turn += 1;
          if (turn === 1) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_add_3",
                  type: "function" as const,
                  function: {
                    name: "batch_manage_job_sources",
                    arguments: JSON.stringify({
                      action: "add",
                      requestSummary: "Batch undo edge-case test",
                      sources: [
                        {
                          url: "https://job-boards.greenhouse.io/Acme/",
                          label: "Acme Alias",
                        },
                        {
                          url: "https://careers.one.test/jobs",
                          label: "One Co",
                        },
                        {
                          url: "https://careers.two.test/jobs",
                          label: "Two Co",
                        },
                        {
                          url: "https://careers.three.test/jobs",
                          label: "Three Co",
                        },
                      ],
                    }),
                  },
                },
              ],
              finishReason: "tool_calls" as const,
            });
          }
          return Promise.resolve({
            content: "Added One Co, Two Co, and Three Co; skipped Acme alias.",
            finishReason: "stop" as const,
          });
        },
      }),
    };

    const host = new AssistantSessionHost({
      repository,
      service: harness.service,
      ports,
      resolveModel: () => ({ kind: "ready", handle: scriptedHandle }),
      publish: () => undefined,
      log: () => undefined,
    });

    try {
      const sent = await host.sendMessage({
        conversationId: null,
        clientMessageId: "client_edge_1",
        text: "Add these boards",
        context: defaultContext(),
      });

      const deadline = Date.now() + 5_000;
      let reply = null;
      while (Date.now() < deadline) {
        const view = await host.readConversation({
          conversationId: sent.conversationId,
        });
        const assistantMessage = view.messages.find(
          (message) => message.role === "assistant",
        );
        if (assistantMessage && !view.activeTurn) {
          reply = assistantMessage;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      if (!reply) throw new Error("Expected assistant reply");
      const card = reply.parts.find((part) => part.type === "added_sources");
      if (card?.type !== "added_sources")
        throw new Error("Expected added_sources");

      // Alias was skipped cleanly; 3 new sites added.
      expect(card.added).toHaveLength(3);
      expect(card.skippedDuplicates).toHaveLength(1);

      // Remove row 1 individually, and simulate search metadata update on row 2.
      sites.remove(card.added[0]!.id);
      sites.record(card.added[1]!.id, {
        health: "healthy",
        lastSearchedAt: "2026-12-09T18:00:00.000Z",
      });

      // Undo batch cleanly removes rows 2 & 3 with NO false conflict on row 1.
      const undoOutcome = await host.undoChange(
        sent.conversationId,
        card.receiptId!,
      );
      expect(undoOutcome.receipt.status).toBe("undone");
      expect(undoOutcome.message).not.toContain("changed again since");
      expect(sites.counts().all).toBe(1);
    } finally {
      await host.shutdown();
      store.close();
    }
  });

  it("supports offline fixture injection through ports.probeJobSources without calling global fetch", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Network must not be contacted"));
    const { context, sites } = researchContext();
    sites.push({
      id: 1,
      url: "https://synthetic.example.test/jobs",
      label: "synthetic.example.test/jobs",
      enabled: true,
    });
    const probedUrls: string[] = [];
    context.ports.probeJobSources = (input) => {
      probedUrls.push(...input.urls);
      return probeJobSources({
        ...input,
        probeUrl: ({ rawUrl, canonicalUrl }) =>
          Promise.resolve({
            url: rawUrl,
            canonicalUrl,
            evidence: "page",
            reachable: true,
            statusCode: 200,
            detectedProvider: null,
            sampleJobCount: 1,
            sampleJobs: [
              {
                title: "Staff Product Designer",
                company: "Synthetic Co",
                location: "Remote",
                url: `${canonicalUrl}/staff-designer`,
              },
            ],
            sampleTitles: ["Staff Product Designer"],
            sampleLocations: ["Remote"],
            antiBotDetected: false,
            antiBotReason: null,
            error: null,
          }),
      });
    };

    const first = (await probeJobSourcesTool.execute(
      { urls: ["https://synthetic.example.test/jobs"] },
      context,
    )) as {
      data: {
        boards: { alreadyAdded: boolean; reusedThisTurn: boolean; sampleJobCount: number | null }[];
      };
    };
    const second = (await probeJobSourcesTool.execute(
      { urls: ["https://synthetic.example.test/jobs"] },
      context,
    )) as {
      data: {
        boards: { alreadyAdded: boolean; reusedThisTurn: boolean }[];
      };
    };

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(probedUrls).toEqual([
      "https://synthetic.example.test/jobs",
      "https://synthetic.example.test/jobs",
    ]);
    expect(first.data.boards[0]).toMatchObject({
      alreadyAdded: true,
      reusedThisTurn: false,
      sampleJobCount: 1,
    });
    expect(second.data.boards[0]).toMatchObject({
      alreadyAdded: true,
      reusedThisTurn: true,
    });
  });

  it("includes search continuation, zero-site, and transient-outage facts in the assistant prompt", () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("keep_reading");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "never start a fresh start_search instead",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "leave healthy and unchecked sites enabled",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "follow their choice regardless of health",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "do not probe or recommend external public URLs on your own",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain("readFreshUnsaved");
  });

  const smartBoard = "https://jobs.smartrecruiters.com/Example";
  const smartApi =
    "https://api.smartrecruiters.com/v1/companies/Example/postings";
  const smartSummary = {
    id: "1",
    name: "Engineer",
    company: { name: "Example" },
    location: { fullLocation: "Berlin" },
  };

  it("fetches posting details before saving a summary-only card", async () => {
    const opening = smartBoard + "/1";
    const requested: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input);
      requested.push(url);
      if (url === smartApi + "/1")
        return Promise.resolve(
          jsonResponse(
            {
              ...smartSummary,
              jobAd: {
                sections: { jobDescription: { text: "<p>Build APIs.</p>" } },
              },
            },
            200,
            url,
          ),
        );
      return Promise.resolve(
        jsonResponse({ totalFound: 1, content: [smartSummary] }, 200, url),
      );
    });
    const { selection, failures } = await readSourceOpenings({
      url: smartBoard,
      openingUrls: [opening],
    });
    expect(requested).toContain(smartApi + "/1");
    expect(failures.size).toBe(0);
    expect(selection.get(opening)?.description).toBe("Build APIs.");
  });

  it("keeps partial listings and reports a failed next page for unresolved selections", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input);
      return Promise.resolve(
        url.endsWith("offset=0")
          ? jsonResponse({ totalFound: 2, content: [smartSummary] }, 200, url)
          : jsonResponse({}, 503, url),
      );
    });
    const [probe] = await probeJobSources({
      urls: [smartBoard],
      existingSiteUrls: [],
    });
    expect(probe).toMatchObject({
      reachable: true,
      sampleJobCount: 1,
      activeFeedVerified: false,
    });
    expect(probe?.feed?.warning).toContain("503");
    const missing = smartBoard + "/2";
    const { failures } = await readSourceOpenings({
      url: smartBoard,
      openingUrls: [missing],
    });
    expect(failures.get(missing)).toContain("503");
  });

  it("probes SmartRecruiters, Pinpoint, and Recruitee boards directly through their structured active-openings JSON feeds without HTML anti-bot scraping", async () => {
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      fetched.push(url);
      if (url.startsWith("https://api.smartrecruiters.com/v1/companies/Mirantis/postings")) {
        return Promise.resolve(
          jsonResponse({
            totalFound: 1,
            content: [
              {
                id: "744000167282079",
                name: "Staff Full Stack Engineer",
                company: { name: "Mirantis" },
                releasedDate: "2026-12-15T18:15:52.656Z",
                location: { fullLocation: "Remote, Europe", remote: true },
              },
            ],
          }),
        );
      }
      if (url === "https://intandem.pinpointhq.com/postings.json") {
        return Promise.resolve(
          jsonResponse({
            data: [
              {
                id: "p1",
                title: "Senior Staff Software Engineer",
                url: "https://intandem.pinpointhq.com/postings/p1",
                description: "<p>Build distributed services.</p>",
                workplace_type: "remote",
                location: { name: "Remote" },
              },
            ],
          }),
        );
      }
      if (url === "https://intandem.pinpointhq.com/") {
        return Promise.resolve(
          htmlResponse("<html><head><title>Jobs at In Tandem | In Tandem Careers</title></head></html>"),
        );
      }
      if (url === "https://bunq.recruitee.com/api/offers/") {
        return Promise.resolve(
          jsonResponse({
            offers: [
              {
                id: 42,
                slug: "backend-engineer",
                title: "Backend Engineer",
                status: "published",
                company_name: "bunq",
                location: "Amsterdam, Netherlands",
                careers_url: "https://bunq.recruitee.com/o/backend-engineer",
                description: "<p>Own banking APIs.</p>",
              },
            ],
          }),
        );
      }
      if (url === "https://bunq.recruitee.com/") {
        return Promise.resolve(
          htmlResponse("<html><head><title>bunq Careers</title></head></html>"),
        );
      }
      return Promise.resolve(new Response("Blocked", { status: 403 }));
    });

    const results = await probeJobSources({
      urls: [
        "https://jobs.smartrecruiters.com/Mirantis",
        "https://intandem.pinpointhq.com/",
        "https://bunq.recruitee.com/",
      ],
      existingSiteUrls: [],
    });

    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({
      reachable: true,
      evidence: "feed",
      activeFeedVerified: true,
      detectedProvider: "smartrecruiters",
      sampleJobCount: 1,
      antiBotDetected: false,
    });
    expect(results[1]).toMatchObject({
      reachable: true,
      evidence: "feed",
      activeFeedVerified: true,
      detectedProvider: "pinpoint",
      sampleJobCount: 1,
    });
    expect(results[2]).toMatchObject({
      reachable: true,
      evidence: "feed",
      activeFeedVerified: true,
      detectedProvider: "recruitee",
      sampleJobCount: 1,
    });
    expect(fetched).not.toContain("https://jobs.smartrecruiters.com/Mirantis");
  });

  it("probes BambooHR summaries and fetches only a selected posting's full detail", async () => {
    const board = "https://sample.bamboohr.com/careers";
    const opening = board + "/74";
    const row = {
      id: "74",
      jobOpeningName: "Platform Engineer",
      atsLocation: { city: "Berlin", country: "Germany" },
      isRemote: true,
    };
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input);
      fetched.push(url);
      if (url === board + "/list")
        return Promise.resolve(
          jsonResponse(
            {
              meta: { totalCount: 2 },
              result: [row, { ...row, id: "75" }],
            },
            200,
            url,
          ),
        );
      if (url === opening + "/detail")
        return Promise.resolve(
          jsonResponse(
            {
              result: {
                jobOpening: {
                  ...row,
                  jobOpeningStatus: "Open",
                  description: "<p>Build &amp; test APIs.</p>",
                },
              },
            },
            200,
            url,
          ),
        );
      return Promise.reject(new Error("Unexpected request " + url));
    });
    const { probe } = researchContext();
    expect(await probe([board])).toMatchObject({
      results: [{ feed: { url: board + "/list" } }],
      boards: [
        {
          detectedProvider: "bamboohr",
          evidence: "feed",
          activeFeedVerified: true,
          sampleJobCount: 2,
        },
      ],
    });
    expect(fetched).toEqual([board + "/list"]);
    const { selection, failures } = await readSourceOpenings({
      url: board,
      boardLabel: "Sample",
      openingUrls: [opening],
    });
    expect(failures.size).toBe(0);
    expect(selection.get(opening)).toMatchObject({
      title: row.jobOpeningName,
      company: "Sample",
      location: "Berlin, Germany",
      atsProvider: "bamboohr",
      workMode: ["remote"],
      description: "Build & test APIs.",
    });
    expect(fetched).toEqual([
      board + "/list",
      board + "/list",
      opening + "/detail",
    ]);
  });

  it("verifies Personio and Teamtailor active openings via probe_job_sources using only XML", async () => {
    const personio = "https://sample.jobs.personio.com/";
    const teamtailor = "https://sample.teamtailor.com/";
    const feeds = new Map([
      [
        personio + "xml",
        `<workzag-jobs><position>
        <id>101</id><name>Developer</name><subcompany>Sample Labs</subcompany><office>Berlin</office>
        <jobDescriptions><jobDescription><value>Build tools.</value></jobDescription></jobDescriptions>
      </position></workzag-jobs>`,
      ],
      [
        teamtailor + "jobs.rss",
        `<rss><channel><title>Sample Labs</title><item>
        <title>Analyst</title><link>${teamtailor}jobs/102-analyst</link>
        <description>Build reports.</description>
      </item></channel></rss>`,
      ],
    ]);
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input);
      fetched.push(url);
      const xml = feeds.get(url);
      return Promise.resolve(
        new Response(xml, {
          status: xml ? 200 : 403,
          headers: { "Content-Type": "application/xml" },
        }),
      );
    });
    const { probe } = researchContext();
    expect(await probe([personio, teamtailor])).toMatchObject({
      results: [{ reachable: true }, { reachable: true }],
      boards: ["personio", "teamtailor"].map((detectedProvider) => ({
        detectedProvider,
        evidence: "feed",
        activeFeedVerified: true,
        sampleJobCount: 1,
      })),
    });
    expect(fetched.sort()).toEqual([...feeds.keys()].sort());
  });

  it("distinguishes fresh open unsaved listings from stale and expired postings in probe_job_sources", async () => {
    const now = "2026-12-15T12:00:00.000Z";
    const { context } = researchContext();
    context.session.now = () => now;
    context.ports.readCommand = vi.fn((name: string) =>
      Promise.resolve(
        name === "saved_jobs_by_url"
          ? [{ url: "https://jobs.lever.co/freshco/already-saved", id: 99 }]
          : { rows: [], nextCursor: null },
      ),
    ) as AssistantHostPorts["readCommand"];

    const leverFeedUrl = "https://jobs.lever.co/freshco";
    const htmlBoardUrl = "https://careers.mixed.test/jobs";
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const href =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (href.includes("api.lever.co/v0/postings/freshco")) {
        return Promise.resolve(
          jsonResponse([
            {
              id: "old-1",
              text: "Legacy Backend Role",
              hostedUrl: `${leverFeedUrl}/old-1`,
              categories: { location: "Remote" },
              createdAt: Date.parse("2026-05-01T00:00:00.000Z"),
            },
            {
              id: "already-saved",
              text: "Saved Fresh Role",
              hostedUrl: `${leverFeedUrl}/already-saved`,
              categories: { location: "Remote" },
              createdAt: Date.parse("2026-12-13T00:00:00.000Z"),
            },
            {
              id: "fresh-older",
              text: "Staff TypeScript Engineer",
              hostedUrl: `${leverFeedUrl}/fresh-older`,
              categories: { location: "Remote EU" },
              createdAt: Date.parse("2026-12-01T00:00:00.000Z"),
            },
            {
              id: "fresh-newest",
              text: "AI Systems Engineer",
              hostedUrl: `${leverFeedUrl}/fresh-newest`,
              categories: { location: "Remote EU" },
              createdAt: Date.parse("2026-12-14T10:00:00.000Z"),
            },
            {
              id: "undated",
              text: "General Application",
              hostedUrl: `${leverFeedUrl}/undated`,
              categories: { location: "Remote" },
            },
          ]),
        );
      }
      return Promise.resolve(
        htmlResponse(
          `<script type="application/ld+json">${JSON.stringify([
            {
              "@type": "JobPosting",
              title: "Expired Role",
              url: "https://careers.mixed.test/jobs/expired",
              datePosted: "2026-12-01",
              validThrough: "2026-12-10",
            },
            {
              "@type": "JobPosting",
              title: "Seven Month Old Role",
              url: "https://careers.mixed.test/jobs/stale",
              datePosted: "2026-05-10",
            },
            {
              "@type": "JobPosting",
              title: "Fresh Page Role",
              url: "https://careers.mixed.test/jobs/fresh",
              datePosted: "2026-12-12",
            },
          ])}</script>`,
        ),
      );
    });

    const probe = await probeJobSourcesTool.execute(
      { urls: [leverFeedUrl, htmlBoardUrl] },
      context,
    );
    expect(probe.summary).toContain("4 posted <=30d");
    expect(probe.summary).toContain("2 older >30d");
    expect(probe.summary).toContain("1 expired");

    const data = probe.data as {
      boards: {
        url: string;
        evidence: string;
        activeFeedVerified?: boolean;
        sampleJobCount: number;
        freshness: {
          windowDays: number;
          recent7d: number;
          recent30d: number;
          olderThan30d: number;
          expired: number;
          undated: number;
          unsavedRecent30d: number;
          newestPostedAt: string | null;
          oldestPostedAt: string | null;
        };
        readFreshUnsaved?: { handle: string; cursor: number; limit: number };
      }[];
    };

    expect(data.boards[0]).toMatchObject({
      url: leverFeedUrl,
      evidence: "feed",
      activeFeedVerified: true,
      sampleJobCount: 5,
      freshness: {
        windowDays: 30,
        recent7d: 2,
        recent30d: 3,
        olderThan30d: 1,
        expired: 0,
        undated: 1,
        unsavedRecent30d: 2,
      },
    });
    // readFreshUnsaved returns only fresh (<=30d) unsaved rows, newest first.
    const freshRows = (
      await readResultTool.execute(data.boards[0]!.readFreshUnsaved!, context)
    ).data as { items: { url: string; title: string }[] };
    expect(freshRows.items.map((row) => row.title)).toEqual([
      "AI Systems Engineer",
      "Staff TypeScript Engineer",
    ]);

    expect(data.boards[1]).toMatchObject({
      url: htmlBoardUrl,
      evidence: "page",
      sampleJobCount: 3,
      freshness: {
        windowDays: 30,
        recent7d: 1,
        recent30d: 1,
        olderThan30d: 1,
        expired: 1,
        undated: 0,
        unsavedRecent30d: 1,
      },
    });
    expect(data.boards[1]?.activeFeedVerified).toBeUndefined();
  });

  it("instructs translating probe camelCase keys into plain human language in prompt and tool descriptions", async () => {
    const { ASSISTANT_SYSTEM_PROMPT } = await import("../prompt");
    const { recommendJobSourcesTool } = await import("./recommend-job-sources");

    for (const text of [
      ASSISTANT_SYSTEM_PROMPT,
      probeJobSourcesTool.description,
      recommendJobSourcesTool.description,
    ]) {
      expect(text).toContain("active direct ATS feed");
      expect(text).toContain("posted in the last 30 days");
      expect(text).toContain("older than 30 days");
      expect(text).toMatch(/never.*camelCase|never.*JSON property names/iu);
    }
  });
});
