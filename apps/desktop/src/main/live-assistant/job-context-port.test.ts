import type { FoundJob } from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { expect, test, vi } from "vitest";
import { getJobStore } from "../services/job-store";
import { resolveJob, searchJobs } from "./job-context-port";

vi.mock("../services/job-store", () => ({ getJobStore: vi.fn() }));

function found(n: number, overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: `Frontend Engineer ${n}`,
    company: `Company ${n % 7}`,
    location: n % 2 ? "Remote" : "Berlin, Germany",
    workModes: n % 2 ? ["remote"] : ["onsite"],
    url: `https://board.example.test/jobs/${n}?utm_source=x`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: "2026-10-20T00:00:00.000Z",
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
    ...overrides,
  };
}

test("job search only exposes link metadata and reads the posting when selected", () => {
  const store = openJobStore(":memory:");
  try {
    vi.mocked(getJobStore).mockReturnValue(store);
    store.saveFoundJobs({
      searchId: "test",
      jobs: Array.from({ length: 15 }, (_, i) => found(i)),
    });
    expect(searchJobs({ text: "" }).rows).toEqual([]);
    const page = searchJobs({ text: "Frontend" });
    expect(page.rows).toHaveLength(12);
    const more = searchJobs({
      text: "Frontend",
      cursor: page.nextCursor ?? undefined,
    });
    expect(more.rows).toHaveLength(3);
    const job = page.rows[0]!;
    expect(Object.keys(job).sort()).toEqual(["company", "id", "title"]);
    expect(resolveJob(job.id, false).context).toContain("Listing");
    expect(resolveJob(job.id, false, false).context).toBe("");
    expect(() => resolveJob(job.id, true)).toThrow("No base resume");
    expect(() => resolveJob(9999, false)).toThrow("no longer available");
  } finally {
    store.close();
  }
});

test("saved pay and related roles stay local when the original board is unsupported", async () => {
  const store = openJobStore(":memory:");
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  try {
    vi.mocked(getJobStore).mockReturnValue(store);
    store.saveFoundJobs({
      searchId: "co",
      jobs: [
        found(1, {
          salaryText: "EUR 60,000 per year",
          description: "Large posting ".repeat(100),
        }),
        found(8, { salaryText: "EUR 80 per hour" }),
        found(9, { company: "Company 10" }),
      ],
    });
    const row = searchJobs({ text: "Engineer 1" }).rows.find(
      (job) => job.title === "Frontend Engineer 1",
    )!;
    const { prep } = resolveJob(row.id, false);
    expect(prep.facts).toMatchObject({
      pay: "EUR 60,000 per year",
      submittedAt: null,
      board: null,
    });
    const at = Date.parse("2026-10-27T08:00:00Z");
    store
      .sql(
        "INSERT INTO applications (job_id,mode,state,attempt,queued_at,updated_at,submitted_at) VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)",
      )
      .run(row.id, at, at, at);
    expect(resolveJob(row.id, false).prep.facts.submittedAt).toBe(
      new Date(at).toISOString(),
    );
    expect(prep.facts.overview.length).toBeLessThanOrEqual(480);
    const data = await prep.openings(new AbortController().signal);
    expect(data.roles).toMatchObject([
      { title: "Frontend Engineer 8", pay: "EUR 80 per hour" },
    ]);
    expect(data.source).toContain("unverified");
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    store.close();
  }
});

test("public lookup is opt-in, reads a known board, and keeps advertised ranges with their locations", async () => {
  const store = openJobStore(":memory:");
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        {
          id: "one",
          text: "Original",
          hostedUrl: "https://jobs.lever.co/acme/one",
        },
        {
          id: "two",
          text: "Design lead",
          hostedUrl: "https://jobs.lever.co/acme/two",
          categories: { location: "Berlin" },
          salaryRange: {
            currency: "EUR",
            min: 65000,
            max: 82000,
            interval: "per-year-salary",
          },
        },
        {
          id: "three",
          text: "Internal",
          isListed: false,
          hostedUrl: "https://jobs.lever.co/acme/three",
        },
      ]),
    )
    .mockRejectedValueOnce(new Error("Offline"));
  vi.stubGlobal("fetch", request);
  try {
    vi.mocked(getJobStore).mockReturnValue(store);
    store.saveFoundJobs({
      searchId: "co",
      jobs: [
        found(1, {
          url: "https://jobs.lever.co/acme/one?ref=private",
          description: "Local description",
        }),
      ],
    });
    const row = searchJobs({ text: "Engineer" }).rows[0]!;
    const { prep } = resolveJob(row.id, false);
    expect(request).not.toHaveBeenCalled();
    expect(prep.facts.board).toBe("lever");
    const signal = new AbortController().signal;
    const result = await prep.openings(signal);
    expect(request).toHaveBeenCalledWith(
      "https://api.lever.co/v0/postings/acme?mode=json&limit=250&skip=0",
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
    expect(result.roles).toMatchObject([
      {
        title: "Design lead",
        location: "Berlin",
        pay: "EUR 65000–82000 per year",
      },
    ]);
    expect((await prep.openings(signal)).source).toContain("Board unavailable");
  } finally {
    vi.unstubAllGlobals();
    store.close();
  }
});

test.each([
  {
    url: "https://job-boards.greenhouse.io/example/jobs/123",
    expected:
      "https://boards-api.greenhouse.io/v1/boards/example/jobs?content=true",
    other: {
      id: 456,
      absolute_url: "https://job-boards.greenhouse.io/example/jobs/456",
      location: { name: "Amsterdam" },
    },
  },
  {
    url: "https://jobs.ashbyhq.com/example/123",
    expected:
      "https://api.ashbyhq.com/posting-api/job-board/example?includeCompensation=true",
    other: {
      id: "456",
      jobUrl: "https://jobs.ashbyhq.com/example/456",
      location: "Amsterdam",
    },
  },
])(
  "reads the employer board behind $url without sending the saved listing",
  async ({ url, expected, other }) => {
    const store = openJobStore(":memory:");
    const request = vi.fn().mockResolvedValueOnce(
      Response.json({
        jobs: [
          { ...other, title: "Engineer", id: 123 },
          { ...other, title: "Lead" },
        ],
      }),
    );
    vi.stubGlobal("fetch", request);
    try {
      vi.mocked(getJobStore).mockReturnValue(store);
      store.saveFoundJobs({
        searchId: "co",
        jobs: [found(1, { applyUrl: url })],
      });
      const row = searchJobs({ text: "Engineer" }).rows[0]!;
      const { prep } = resolveJob(row.id, false);
      const result = await prep.openings(new AbortController().signal);
      expect(request.mock.calls[0]?.[0]).toBe(expected);
      expect(result.roles).toMatchObject([
        { title: "Lead", location: "Amsterdam", pay: null },
      ]);
    } finally {
      vi.unstubAllGlobals();
      store.close();
    }
  },
);
