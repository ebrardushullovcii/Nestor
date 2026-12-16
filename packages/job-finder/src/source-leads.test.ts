import { JOB_COMMANDS } from "@nestor/contracts";
import { createJobSitesStore, openJobStore } from "@nestor/db/job-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantCommandTools } from "./assistant/command-tools";
import type { AssistantToolContext } from "./assistant/tool-kit";
import { createJobCommandRunner } from "./job-commands";
import { createSourceLeadReader } from "./source-leads";

describe("list_source_leads", () => {
  let store: ReturnType<typeof openJobStore>;
  let run: ReturnType<typeof createJobCommandRunner>;
  beforeEach(() => {
    store = openJobStore(":memory:");
    run = createJobCommandRunner({ store });
  });
  afterEach(() => store.close());

  function save(
    url: string,
    score = -1,
    applyUrl: string | null = null,
    title = "Designer",
    company = "Example",
  ) {
    return Number(
      store
        .sql(
          `INSERT INTO jobs
      (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url, fit_score)
      VALUES ('hidden', 1, ?, ?, 'Remote', 1, 1, 'Source', ?, ?, ?)`,
        )
        .run(title, company, url, applyUrl, score).lastInsertRowid,
    );
  }

  it("names a board by address when the employer was unstated and finds the saved location", async () => {
    for (const [board, company] of [
      ["north", "Company not stated"],
      ["south", "Company not stated on card"],
    ] as const) {
      save(
        `https://jobs.lever.co/${board}/123`,
        81,
        null,
        "Developer",
        company,
      );
    }
    const result = await run("list_source_leads", { text: "developer remote" });
    expect(result.rows.map((row) => row.label)).toEqual([
      "jobs.lever.co/north",
      "jobs.lever.co/south",
    ]);
  });

  it("counts jobs once across posting, application, alternate sightings and aliases, including historical stages", async () => {
    const jobId = save(
      "https://boards.greenhouse.io/team/jobs/123?ref=private",
      65,
      "https://job-boards.greenhouse.io/Team/jobs/123#apply",
      "Developer",
      "Studio",
    );
    store
      .sql(
        `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
      VALUES (?, 'https://jobs.eu.lever.co/europe/abc/apply', 'a', '1', 'A', 'https://boards.greenhouse.io/team/jobs/123', 1),
             (?, 'https://example.test/123', 'b', '2', 'B', 'https://jobs.ashbyhq.com/studio/abc/application?src=private', 2)`,
      )
      .run(jobId, jobId);
    save(
      "https://example.test/456",
      64,
      "https://job-boards.greenhouse.io/team/jobs/456",
      "Researcher",
      "Old name",
    );
    save("https://jobs.lever.co/europe/xyz");
    const writes = () => store.sql("SELECT total_changes() AS writes").get();
    const before = writes();
    const first = await run("list_source_leads", { limit: 1 });
    expect(first.nextCursor).toBeTruthy();
    expect(first).toMatchObject({
      total: 4,
      rows: [
        {
          url: "https://boards.greenhouse.io/team",
          label: "Studio",
          jobs: 2,
          goodFits: 1,
          example: {
            jobId,
            title: "Developer",
            location: "Remote",
            fitScore: 65,
          },
        },
      ],
    });
    const next = await run("list_source_leads", {
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(next.rows[0]?.url).toBe("https://jobs.ashbyhq.com/studio");
    const rest = await run("list_source_leads", { cursor: next.nextCursor });
    expect(rest.rows).toMatchObject([
      { url: "https://jobs.eu.lever.co/europe", goodFits: 1, jobs: 1 },
      {
        url: "https://jobs.lever.co/europe",
        goodFits: 0,
        jobs: 1,
        example: { fitScore: null },
      },
    ]);
    expect(rest.nextCursor).toBeNull();
    for (const text of [
      "job-boards.greenhouse",
      "Old NAME",
      "  team researcher  ",
    ]) {
      expect(await run("list_source_leads", { text })).toEqual({
        total: 1,
        nextCursor: null,
        rows: first.rows,
      });
    }
    expect(await run("list_source_leads", { text: "private" })).toEqual({
      total: 0,
      nextCursor: null,
      rows: [],
    });
    expect(writes()).toEqual(before);
  });

  it("ranks by fit before volume and keeps the cursor stable when an earlier board disappears", async () => {
    save("https://jobs.lever.co/top/1", 65);
    save("https://jobs.lever.co/top/2", 75);
    save("https://jobs.lever.co/new/3", 90);
    for (let i = 0; i < 3; i++) save("https://jobs.lever.co/big/" + i, 64);
    const page = await run("list_source_leads", { limit: 1 });
    expect(page.rows).toMatchObject([
      {
        url: "https://jobs.lever.co/top",
        jobs: 2,
        goodFits: 2,
        example: { fitScore: 75 },
      },
    ]);
    store.db.exec("DELETE FROM jobs WHERE fit_score IN (65, 75)");
    const next = await run("list_source_leads", { cursor: page.nextCursor });
    expect(next.rows.map((lead) => lead.url)).toEqual([
      "https://jobs.lever.co/new",
      "https://jobs.lever.co/big",
    ]);
  });

  it("keeps disabled and enabled sites out by recommendation identity and refreshes after edits", () => {
    const sites = createJobSitesStore(store);
    const id = save("https://job-boards.greenhouse.io/Team/jobs/100", 99);
    save("https://jobs.ashbyhq.com/design/xyz");
    const read = createSourceLeadReader(sites);
    const query = JOB_COMMANDS.list_source_leads.input.parse({});
    expect(read(query).total).toBe(2);
    sites.add({
      text: "https://boards.greenhouse.io/team/?utm_source=old\nhttps://jobs.ashbyhq.com/design",
    });
    const alias = sites
      .list()
      .rows.find((row) => row.url.includes("greenhouse"))!;
    sites.update({ id: alias.id, enabled: false });
    expect(read(query).total).toBe(0);
    sites.remove(alias.id);
    expect(read(query).rows).toMatchObject([{ goodFits: 1 }]);
    store.sql("UPDATE jobs SET fit_score=0, location='' WHERE id=?").run(id);
    expect(read(query).rows).toMatchObject([
      { goodFits: 0, example: { fitScore: 0, location: null } },
    ]);
    expect(() =>
      store.transaction(() => {
        store.db.exec("DELETE FROM jobs");
        expect(read(query).total).toBe(0);
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    expect(read(query).total).toBe(1);
  });

  it("exposes only public board landing URLs through the Assistant read tool", async () => {
    for (const url of [
      "https://example.test/careers/987?token=private",
      "https://jobs.lever.co/",
      "https://api.lever.co/v0/postings/other/111",
      "https://api.ashbyhq.com/posting-api/job-board/team",
      "https://jobs.ashbyhq.com.evil.test/other/999",
      "https://person:private@jobs.lever.co/other/123",
      "https://jobs.lever.co/other%2Fsecret/123",
      "https://jobs.lever.co/bad%xx/123",
      "https://boards.greenhouse.io/embed/job_app?for=other&token=123",
      "https://www.linkedin.com/jobs/view/111",
      "https://tenant.wd1.myworkdayjobs.com/wday/cxs/tenant/site/job/xyz",
      "file://jobs.lever.co/other/123",
      "not a URL",
      "https://tenant.wd1.myworkdayjobs.com/en-US/site/job/area/role_999/apply?src=private",
      "https://apply.workable.com/firm/j/xyz/apply/#private",
    ])
      save(url);
    save(
      "https://jobs.lever.co/caf%C3%A9/123",
      -1,
      null,
      "Designer https://jobs.lever.co/caf%C3%A9/123/apply?token=private",
      "https://person:private@jobs.lever.co/caf%C3%A9/123",
    );
    const command = assistantCommandTools(JOB_COMMANDS, run, {
      group: "jobs",
    }).find((tool) => tool.name === "list_source_leads")!;
    expect(command.effect).toBe("read");
    const result = await command.execute({}, {
      session: { assertCurrent: vi.fn() },
    } as unknown as AssistantToolContext);
    expect(result.data).toEqual(await run("list_source_leads", {}));
    expect(result.data).toMatchObject({
      total: 3,
      rows: [
        { url: "https://apply.workable.com/firm" },
        {
          url: "https://jobs.lever.co/caf%C3%A9",
          label: "jobs.lever.co/caf%C3%A9",
          example: { title: "Designer" },
        },
        { url: "https://tenant.wd1.myworkdayjobs.com/en-US/site" },
      ],
    });
    expect(JSON.stringify(result.data)).not.toContain("private");
  });

  it("reuses one scan for 11,000 jobs, paging and text searches", () => {
    store.db
      .exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<11000)
      INSERT INTO jobs(stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url, fit_score)
      SELECT 'found', 1, 'Designer '||n, 'Team '||(n%500), '', 1, 1, 'Source',
        'https://example.test/job/'||n, 'https://jobs.lever.co/company-'||(n%500)||'/'||n||'/apply', n%101
      FROM ids;
      INSERT INTO job_sightings(job_id, url, site, source_id, source_label, apply_url, seen_at)
      SELECT id, url, 'source', '1', 'Source', apply_url, 1 FROM jobs;`);
    const sites = createJobSitesStore(store);
    const scan = vi.spyOn(sites, "sourceLeadHistory");
    const read = createSourceLeadReader(sites);
    const query = JOB_COMMANDS.list_source_leads.input.parse({});
    let page = read(query);
    expect(page.total).toBe(500);
    const urls = new Set(page.rows.map(({ url }) => url));
    while (page.nextCursor) {
      page = read({ ...query, cursor: page.nextCursor });
      for (const row of page.rows) urls.add(row.url);
    }
    expect(urls.size).toBe(500);
    expect(read({ ...query, text: "Designer 11000" }).rows).toMatchObject([
      { jobs: 22 },
    ]);
    expect(scan).toHaveBeenCalledOnce();
  });
});
