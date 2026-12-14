import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { JobFilterSchema, type FoundJob } from "@nestor/contracts";
import { openJobStore, resetJobStore, type JobStore } from "./job-store";

let store: JobStore;
let directory: string | undefined;
afterEach(() => {
  store.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

function listing(n: number, description = "Engineering"): FoundJob {
  return {
    title: "Developer " + n,
    company: "Studio " + n,
    location: "Remote",
    workModes: ["remote"],
    url: "https://jobs.example.test/role/" + n,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description,
  };
}

const review = { stage: "found", review: "all" } as const;
const fit = (id: number, score: number, summary = "Saved score") => ({
  id,
  score,
  summary,
  reasons: ["A reason"],
  gaps: ["A gap"],
});

it("reviews open eligibility questions across fit bands without treating a conflict or old question as open", () => {
  store = openJobStore(":memory:");
  const [a, b, c, d] = store.saveFoundJobs({
    searchId: null,
    jobs: [listing(1), listing(2), listing(3), listing(4, "API")],
  }).added as [number, number, number, number];
  const limit = { kind: "eligibility_unconfirmed" as const, countries: [] };
  store.setFit([
    { ...fit(a, 88), limit },
    { ...fit(b, 58), limit },
    { ...fit(c, 26), limit: { kind: "eligibility", countries: ["US"] } },
    { ...fit(d, 41), limit },
  ]);
  store.setFit([fit(b, 85)]);
  const filter = JobFilterSchema.parse({
    stage: "found",
    review: "unconfirmed",
  });
  expect(store.countJobs(filter)).toBe(2);
  const ordinary = store.listJobs({ stage: "found", minFit: 65 }).rows;
  expect(ordinary.find(row => row.id === a)?.eligibilityUnconfirmed).toBe(true);
  expect(ordinary.find(row => row.id === b)?.eligibilityUnconfirmed).toBeFalsy();
  expect(
    store.listJobs({ ...filter, text: "API" }).rows.map((row) => row.id),
  ).toEqual([d]);
  expect(
    store.listJobs({ ...filter, minFit: 65 }).rows.map((row) => row.id),
  ).toEqual([a]);
  expect(store.previewSelectedFits({ filter, except: [d] }).ids).toEqual([a]);
  expect(store.countJobs({ ...filter, sourceIds: ["another"] })).toBe(0);
  expect(store.countJobs({ ...filter, stage: "hidden" })).toBe(0);
  expect(store.unscoredJobIds(10)).toEqual([]);
});

it("finds literal punctuation and decoded old reasons, pages and selects the same matches without waking Fit", () => {
  store = openJobStore(":memory:");
  const [a, b, c] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      listing(1, "x".repeat(20000) + ' TypeScript C++ 100% .NET "local"'),
      listing(2, "TypeScript C# 1000"),
      listing(3, "Typescript C#"),
    ],
  }).added as [number, number, number];
  store.setFit([
    {
      ...fit(a, 32),
      gaps: ['missing "A_B"', "build\\tools", "50%_time"],
      role: { assessment: "possible", explanation: "UI/UX" },
      inputFingerprint: "private-hash",
    },
    fit(b, 55),
    fit(c, 75),
  ]);
  store.setFit([fit(a, 44, "Larger team")]);
  store.syncFitContext("changed");
  expect(store.listJobs({ stage: "found", text: "TypeScript" }).total).toBe(0);
  for (const text of [
    "C++",
    "100%",
    ".NET",
    '"local"',
    '"A_B"',
    "build\\tools",
    "50%_time",
    "C++ UI/UX larger",
  ]) {
    expect(
      store.listJobs({ ...review, text }).rows.map((row) => row.id),
    ).toEqual([a]);
  }
  for (const text of ["private-hash", "explanation", "A%B"])
    expect(store.countJobs({ ...review, text })).toBe(0);
  const query = { ...review, text: "TypeScript", limit: 1 };
  const first = store.listJobs(query);
  expect(first.total).toBe(3);
  expect(first.rows.map((row) => row.id)).toEqual([c]);
  expect(first.rows[0]?.fitStale).toBe(true);
  expect(store.getJob(c)?.fitStale).toBe(true);
  expect(store.listJobs({ stage: "found" }).rows[0]?.fitStale).toBe(false);
  expect(
    store
      .listJobs({ ...query, cursor: first.nextCursor })
      .rows.map((row) => row.id),
  ).toEqual([b]);
  expect(store.countJobs({ ...review, text: "TypeScript", minFit: 65 })).toBe(
    1,
  );
  const filter = JobFilterSchema.parse({ ...review, text: "TypeScript" });
  const selected = store.previewSelectedFits({ filter, except: [b] });
  expect(selected).toMatchObject({
    rowCount: 2,
    deferredCount: 2,
    ids: [a, c],
  });
  expect(selected.estimatedInputTokens).toBeGreaterThan(0);
  expect(store.unscoredJobIds(10)).toEqual([]);
  expect(store.previewSelectedFits({ ids: [] })).toMatchObject({
    rowCount: 0,
    ids: [],
    estimatedBatches: 0,
  });
  store.setStage([c], "hidden");
  store.saveFoundJobs({ searchId: null, jobs: [listing(4, "TypeScript")] });
  expect(store.queueSelectedFits([])).toEqual([]);
  expect(store.queueSelectedFits(selected.ids)).toEqual([a]);
  expect(store.getJobForFit(a)?.fitForceRescore).toBe(true);
  expect(store.getJobForFit(b)?.fitForceRescore).toBeUndefined();
  expect(store.getJobForFit(c)?.fitForceRescore).toBeUndefined();
  expect(
    store.moveJobs({ selection: { filter, except: [a] }, to: "hidden" }).moved,
  ).toBe(2);
});

it("counts and previews all matches past the page, normal count cap and manual move limit", () => {
  store = openJobStore(":memory:");
  store.db.exec(`
    WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<6863)
    INSERT INTO jobs (stage, stage_at, title, company, location, work_modes, fit_score, fit_stale, posted_at, found_at, seen_at, source_label, url)
      SELECT 'found',1,'Engineer','Example','Remote',1,CASE WHEN i<=6861 THEN 44 ELSE 70 END,4,0,1,1,'Board','https://board.example.test/'||i FROM numbers;
    INSERT INTO job_details (job_id,description)
      SELECT id, 'Build services in TypeScript' FROM jobs;
  `);
  const filter = JobFilterSchema.parse({ ...review, text: "TypeScript" });
  const first = store.listJobs(filter);
  expect(first).toMatchObject({ total: 6863, totalCapped: false });
  expect(first.rows).toHaveLength(50);
  expect(store.countJobs({ ...filter, minFit: 65 })).toBe(2);
  const preview = store.previewSelectedFits({ filter, except: [1, 2] });
  expect(preview.ids).toHaveLength(6861);
  expect(preview.deferredCount).toBe(6861);
  expect(store.queueSelectedFits(preview.ids)).toHaveLength(6861);
  expect(store.getJobForFit(1)).toBeNull();
  expect(store.getJobForFit(2)).toBeNull();
});

it("keeps before and after through reopen, re-import and unchanged scores, and distinguishes a changed explanation from crossing Good+", () => {
  directory = mkdtempSync(path.join(tmpdir(), "nestor-history-"));
  const file = path.join(directory, "jobs.sqlite");
  store = openJobStore(file);
  const [a, b, c] = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3].map((n) => listing(n)),
  }).added as [number, number, number];
  store.setFit([fit(a, 64, "Old fit"), fit(b, 65), fit(c, 90)]);
  expect(store.fitHistory(a)).toEqual([]);
  store.setFit([
    fit(a, 65, "New fit"),
    fit(b, 65, "Revised reasons"),
    fit(c, 91),
  ]);
  const history = store.fitHistory(a);
  expect(history).toMatchObject([
    {
      jobId: a,
      before: { score: 64, summary: "Old fit" },
      after: { score: 65, summary: "New fit" },
    },
  ]);
  store.setFit([
    { ...fit(a, 65, "New fit"), scoredAt: "2099-01-01T00:00:00Z" },
  ]);
  store.close();
  store = openJobStore(file);
  expect(store.recordFitHistory(history)).toBe(0);
  expect(store.fitHistory(a)).toHaveLength(2);
  expect(store.listJobs({ ...review, review: "changes" }).total).toBe(3);
  store.setFit([
    { ...fit(a, 65, "Reworded"), scoredAt: "2099-01-03T00:00:00Z" },
  ]);
  const current = store.getJob(b)!.fit!;
  store.recordFitHistory([
    {
      jobId: b,
      before: { ...current, score: 10 },
      after: { ...current, score: 31, scoredAt: "2020-01-01T00:00:00Z" },
    },
  ]);
  expect(store.listJobs({ ...review, review: "new_good" }).rows).toMatchObject([
    { id: a, previousFitScore: 64, fitScore: 65 },
  ]);
  const original = store.getJob(c)!.fit!;
  const entry = {
    jobId: c,
    before: { ...original, summary: "Legacy explanation", score: 33 },
    after: { ...original, scoredAt: "2099-01-02T00:00:00Z" },
  };
  expect(store.recordFitHistory([entry, entry])).toBe(1);
  expect(store.getJob(c)?.fit).toEqual(original);
  expect(store.listJobs({ ...review, text: "Legacy" }).rows).toMatchObject([
    { id: c },
  ]);
  store.setFit([{ ...fit(a, 40), scoredAt: "2099-02-01T00:00:00Z" }]);
  expect(
    store.listJobs({ ...review, review: "new_good" }).rows.map((row) => row.id),
  ).toEqual([c]);
});

it("reuses one scan across pages and counts and never leaks a rolled-back read or another connection's old results", () => {
  directory = mkdtempSync(path.join(tmpdir(), "nestor-review-"));
  const file = path.join(directory, "jobs.sqlite");
  store = openJobStore(file);
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [listing(1, "Go"), listing(2, "Go")],
  });
  const query = { ...review, text: "Go" };
  const prepare = vi.spyOn(store.db, "prepare");
  const first = store.listJobs({ ...query, limit: 1 });
  const scan = prepare.mock.calls.find(([sql]) =>
    sql.includes("json_group_array(id)"),
  );
  expect(scan).toBeDefined();
  const reads = vi.spyOn(store.sql(scan![0]), "get");
  store.listJobs({ ...query, cursor: first.nextCursor });
  expect(store.countJobs(query)).toBe(2);
  expect(reads).not.toHaveBeenCalled();
  expect(() =>
    store.transaction(() => {
      store.setStage(added, "hidden");
      expect(store.countJobs(query)).toBe(0);
      expect(store.listJobs(query).rows).toEqual([]);
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  expect(store.countJobs(query)).toBe(2);
  const other = openJobStore(file);
  try {
    expect(store.countJobs(query)).toBe(2);
    other.setStage(added, "hidden");
    expect(store.countJobs(query)).toBe(0);
  } finally {
    other.close();
  }
});

it("preserves literal regex metacharacters, non-ASCII ASCII-only case folding, multi-row history explanations and filter-wide parity", () => {
  store = openJobStore(":memory:");
  const [a, b, c, d] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      listing(1, "Stack: (core)[v2]*+?^${}|\\ C++ C# .NET 100% 50%_time"),
      listing(2, "Location München pays €90,000 for Go services"),
      listing(3, "Location MÜNCHEN pays $90,000"),
      listing(4, "Plain backend role"),
    ],
  }).added as [number, number, number, number];
  store.setFit([
    {
      ...fit(a, 50, "First summary"),
      reasons: ["Alpha reason"],
      gaps: ["First gap"],
      role: { assessment: "strong", explanation: "EarlyRoleNote" },
      inputFingerprint: "secret-fp-1",
    },
    fit(b, 60, "Beta summary"),
    fit(c, 70, "Gamma summary"),
    fit(d, 40, "Delta summary"),
  ]);
  store.setFit([
    {
      ...fit(a, 65, "Second summary"),
      reasons: ["Second reason"],
      gaps: ['Need "A_B" skill'],
      coverage: { assessment: "partial", explanation: "MidCoverageNote" },
    },
  ]);
  store.setFit([
    {
      ...fit(a, 80, "Latest summary"),
      reasons: ["Current reason"],
      gaps: [],
      preferences: { assessment: "match", explanation: "FinalPrefNote" },
    },
  ]);

  const queries = [
    "(core)[v2]*+?^${}|\\",
    "C++",
    "C#",
    ".NET",
    "100%",
    "50%_time",
    "Go",
    "€90,000",
    "münchen",
    "MÜNCHEN",
    "EarlyRoleNote MidCoverageNote FinalPrefNote",
    '"A_B" (core) FinalPrefNote',
    "secret-fp-1",
    "strong",
    "explanation",
    "summary",
    "NoSuchTermAnywhere",
    "L",
  ];
  for (const text of queries) {
    const filter = JobFilterSchema.parse({ ...review, text });
    const indexedIds = store
      .listJobs({ ...filter, limit: 50 })
      .rows.map((row) => row.id)
      .sort((x, y) => x - y);
    const counted = store.countJobs(filter);
    // Inside a transaction, prepareReview yields to the canonical SQL predicate.
    const sqlIds = store.transaction(() =>
      store
        .listJobs({ ...filter, limit: 50 })
        .rows.map((row) => row.id)
        .sort((x, y) => x - y),
    );
    expect(indexedIds, `parity failed for "${text}"`).toEqual(sqlIds);
    expect(counted, `count parity failed for "${text}"`).toBe(sqlIds.length);
    const previewIds = store
      .previewSelectedFits({ filter, except: [] })
      .ids.slice()
      .sort((x, y) => x - y);
    expect(previewIds, `preview parity failed for "${text}"`).toEqual(sqlIds);
  }
  expect(
    store.listJobs({ ...review, text: "münchen" }).rows.map((row) => row.id),
  ).toEqual([b]);
  expect(
    store.listJobs({ ...review, text: "MÜNCHEN" }).rows.map((row) => row.id),
  ).toEqual([c]);
  expect(
    store
      .listJobs({ ...review, text: "EarlyRoleNote MidCoverageNote FinalPrefNote" })
      .rows.map((row) => row.id),
  ).toEqual([a]);
  expect(store.countJobs({ ...review, text: "secret-fp-1" })).toBe(0);
  expect(store.countJobs({ ...review, text: "strong" })).toBe(0);
  expect(store.countJobs({ ...review, text: "explanation" })).toBe(0);

  // Filter-wide move and undo parity
  const moveFilter = JobFilterSchema.parse({ ...review, text: "münchen" });
  const moved = store.moveJobs({
    selection: { filter: moveFilter, except: [] },
    to: "hidden",
  });
  expect(moved.moved).toBe(1);
  expect(store.countJobs(moveFilter)).toBe(0);
  store.undoMove(moved.moveId!);
  expect(
    store.listJobs(moveFilter).rows.map((row) => row.id),
  ).toEqual([b]);
});

it("reuses one scan across trailing/repeated spaces, case differences and reordered terms", () => {
  store = openJobStore(":memory:");
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      listing(1, "React TypeScript systems"),
      listing(2, "Python backend"),
    ],
  });
  const prepare = vi.spyOn(store.db, "prepare");
  const first = store.listJobs({ ...review, text: "React TypeScript" });
  expect(first.total).toBe(1);
  const scan = prepare.mock.calls.find(([sql]) =>
    sql.includes("json_group_array(id)"),
  );
  expect(scan).toBeDefined();
  const reads = vi.spyOn(store.sql(scan![0]), "get");
  for (const variant of [
    "React TypeScript ",
    "  React   TypeScript  ",
    "typescript react",
    "React react TypeScript ",
  ]) {
    expect(store.listJobs({ ...review, text: variant }).total).toBe(1);
    expect(store.countJobs({ ...review, text: variant })).toBe(1);
  }
  expect(reads).not.toHaveBeenCalled();
});

it("stays exact across incremental writes, savepoint rollbacks, raw SQL edits, releaseMemory and resetJobStore", () => {
  store = openJobStore(":memory:");
  const [a, b] = store.saveFoundJobs({
    searchId: null,
    jobs: [listing(1, "Rust systems"), listing(2, "Kotlin mobile")],
  }).added as [number, number];
  expect(
    store.listJobs({ ...review, text: "Rust" }).rows.map((row) => row.id),
  ).toEqual([a]);

  // Savepoint rollback inside committed transaction must preserve exact committed state.
  store.transaction(() => {
    store.db.exec("SAVEPOINT sp_test");
    store.setStage([a], "hidden");
    expect(store.countJobs({ ...review, text: "Rust" })).toBe(0);
    store.db.exec("ROLLBACK TO sp_test; RELEASE sp_test");
    store.db
      .prepare("UPDATE job_details SET description = ? WHERE job_id = ?")
      .run("Rust and Zig systems", b);
  });
  expect(
    store
      .listJobs({ ...review, text: "Rust" })
      .rows.map((row) => row.id)
      .sort((x, y) => x - y),
  ).toEqual([a, b]);
  expect(
    store.listJobs({ ...review, text: "Kotlin" }).rows.map((row) => row.id),
  ).toEqual([]);

  // Raw SQL delete and re-insert of job_details
  store.db.prepare("DELETE FROM job_details WHERE job_id = ?").run(b);
  expect(
    store.listJobs({ ...review, text: "Zig" }).rows.map((row) => row.id),
  ).toEqual([]);
  store.db
    .prepare("INSERT INTO job_details (job_id, description) VALUES (?, ?)")
    .run(b, "Zig embedded");
  expect(
    store.listJobs({ ...review, text: "Zig" }).rows.map((row) => row.id),
  ).toEqual([b]);

  // releaseMemory clears buffers and drops temp triggers cleanly; next query works.
  store.releaseMemory();
  expect(
    store.listJobs({ ...review, text: "Zig" }).rows.map((row) => row.id),
  ).toEqual([b]);
  store.db
    .prepare("UPDATE job_details SET description = ? WHERE job_id = ?")
    .run("Elixir backend", b);
  expect(
    store.listJobs({ ...review, text: "Elixir" }).rows.map((row) => row.id),
  ).toEqual([b]);
  expect(store.countJobs({ ...review, text: "Zig" })).toBe(0);

  // resetJobStore drops and recreates tables (schema_version change); review search recovers cleanly.
  resetJobStore(store);
  expect(store.countJobs({ ...review, text: "Elixir" })).toBe(0);
  const [fresh] = store.saveFoundJobs({
    searchId: null,
    jobs: [listing(99, "PostResetToken")],
  }).added as [number];
  expect(
    store.listJobs({ ...review, text: "PostResetToken" }).rows.map((row) => row.id),
  ).toEqual([fresh]);
});

it("handles cold queries, background sliced warm-up, prefix narrowing and all-match/no-match shortcuts above the sync limit", async () => {
  store = openJobStore(":memory:");
  store.db.exec(`
    WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<600)
    INSERT INTO jobs (stage, stage_at, title, company, location, work_modes, fit_score, fit_stale, posted_at, found_at, seen_at, source_label, url)
      SELECT 'found',1,'Engineer '||i,'Studio','Remote',1,50+(i%40),0,0,1,1,'Board','https://board.example.test/'||i FROM numbers;
    INSERT INTO job_details (job_id,description)
      SELECT id,
        'Build products'
        || CASE WHEN id % 10 = 0 THEN ' with PostgreSQL' ELSE '' END
        || CASE WHEN id % 50 = 0 THEN ' and C++' ELSE '' END
        || CASE WHEN id % 60 = 0 THEN ' plus C#' ELSE '' END
      FROM jobs;
  `);

  // Enter review with empty text to kick off non-blocking sliced warm-up.
  expect(store.listJobs(review).total).toBe(600);
  // Cold/partial search must already match canonical SQL exactly.
  for (const text of ["PostgreSQL", "C++", "NoSuchSkillXYZ"]) {
    const got = store.countJobs({ ...review, text });
    const expected = store.transaction(() => store.countJobs({ ...review, text }));
    expect(got, `cold parity for ${text}`).toBe(expected);
  }

  // Allow gentle 12ms warm-up slices to finish (600 rows = 4 slices ~= 50ms).
  await new Promise((resolve) => setTimeout(resolve, 150));

  for (const [text, expectedCount] of [
    ["E", 600],
    ["P", 600],
    ["Po", 60],
    ["Pos", 60],
    ["Post", 60],
    ["PostgreSQL", 60],
    ["C++", 12],
    ["C#", 10],
    ["NoSuch", 0],
    ["NoSuchSkillXYZ", 0],
  ] as const) {
    const page = store.listJobs({ ...review, text, limit: 50 });
    expect(page.total, `warm total for "${text}"`).toBe(expectedCount);
    expect(store.countJobs({ ...review, text })).toBe(expectedCount);
    expect(
      store.transaction(() => store.countJobs({ ...review, text })),
    ).toBe(expectedCount);
  }
});

it("matches exact punctuated titles like Web Engineer - JS/TS/Flutter in saved review with list, count, fit preview, and move parity", () => {
  store = openJobStore(":memory:");
  const exactTitle = "Web Engineer - JS/TS/Flutter";
  const [exactId, plainId, parensId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      { ...listing(1, "Frontend stack"), title: exactTitle },
      { ...listing(2, "Frontend stack"), title: "Web Engineer JS TS Flutter" },
      { ...listing(3, "Frontend stack"), title: "Web Engineer (JS/TS/Flutter)" },
    ],
  }).added as [number, number, number];
  store.setFit([fit(exactId, 82), fit(plainId, 80), fit(parensId, 78)]);

  const filter = JobFilterSchema.parse({ ...review, text: exactTitle });
  expect(store.listJobs(filter).rows.map((row) => row.id)).toEqual([exactId]);
  expect(store.countJobs(filter)).toBe(1);
  expect(store.countJobs({ ...review, text: "-" })).toBe(1);
  expect(
    store.listJobs({ ...review, text: "JS/TS/Flutter" }).rows.map((row) => row.id),
  ).toEqual([exactId, parensId]);
  expect(store.previewSelectedFits({ filter, except: [] }).ids).toEqual([
    exactId,
  ]);
  const moved = store.moveJobs({
    selection: { filter, except: [] },
    to: "hidden",
  });
  expect(moved.moved).toBe(1);
  expect(store.getJob(exactId)?.stage).toBe("hidden");
  expect(store.getJob(plainId)?.stage).toBe("found");
  expect(store.getJob(parensId)?.stage).toBe("found");
});
