import {
  AI_ACCESS_MESSAGES,
  JobDetailSchema,
  JobFilterSchema,
  JobListQuerySchema,
  type FoundJob,
  type JobChange,
  type WorkMode,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createApplicationStore } from "./applications/application-store";
import { createDailyRunStore } from "./daily-run/daily-run";
import { createResumeStore } from "./resumes/resumes";
import { createJobSitesStore } from "./job-sites/job-sites";
import type { JobStore } from "./shared/store";
import { normalizeUrl } from "./postings/urls";
import { openJobStore } from "./open-job-store";
import { toTextMatch } from "./jobs/list/job-text-query";
import { toWorkModeMask } from "./jobs/list/job-list-filter";
import { getJob } from "./jobs/list/job-detail";
import { belowFloorSql, jobCountSql, jobPageSql } from "./jobs/list/job-list-sql";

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

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

let heldQuestions = 0;
/**
 * Gives a job's application an open question on its current attempt, as
 * Apply does when it stops to ask. Returns the question's id.
 */
function holdOnQuestion(store: JobStore, jobId: number): number {
  const application = store
    .sql("SELECT id, attempt FROM applications WHERE job_id = ?")
    .get(jobId) as { id: number; attempt: number };
  heldQuestions += 1;
  const { id } = store
    .sql(
      `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
       VALUES ('question', ?, '', '', 'A question', 'text', '[]', 1) RETURNING id`,
    )
    .get(`held_${heldQuestions}`) as { id: number };
  store
    .sql(
      "INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (?, ?, ?, ?)",
    )
    .run(application.id, application.attempt, `held_${heldQuestions}`, id);
  return id;
}

describe("job store", () => {
  it("keeps shortlist status totals, paging and actions on the same jobs, including previous posting checks", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 12 }, (_, i) => found(i + 1)),
    });
    store.setStage(added, "shortlisted");
    const resumes = createResumeStore(store);
    for (const id of added) {
      resumes.startWriting(id, "original");
      if (id <= 4)
        resumes.failWriting(
          id,
          "The posting is region-ineligible: Place",
          undefined,
          id === 1
            ? {}
            : { postingResult: { category: "place", reason: "Place" } },
        );
      else if (id === 5)
        resumes.failWriting(id, "Could not verify", undefined, {
          recoverableRead: true,
        });
      else if (id !== 6) resumes.finishWriting(id, null);
    }
    store
      .sql("UPDATE resumes SET posting_result_json=NULL,error=? WHERE job_id=2")
      .run(
        "The posting is excluded by employer history or cooldown: Already applied to this posting",
      );
    const appAt = Date.now() + 1_000;
    const addApplication = store.sql(
      "INSERT INTO applications(job_id,mode,state,attempt,queued_at,updated_at) VALUES (?,'confirm_before_submit',?,1,?,?)",
    );
    for (const [i, state] of [
      "needs_you",
      "ready",
      "uncertain",
      "failed",
      "stopped",
    ].entries())
      addApplication.run(7 + i, state, appAt, appAt);
    // The one held in Needs you waits on a question.
    holdOnQuestion(store, 7);
    const query = { stage: "shortlisted", shortlistStatus: "place" } as const;
    const first = store.listJobs({ ...query, limit: 1 });
    expect(first.total).toBe(2);
    expect(first.rows.map((r) => r.id)).toEqual([4]);
    expect(
      store
        .listJobs({ ...query, cursor: first.nextCursor })
        .rows.map((r) => r.id),
    ).toEqual([3]);
    const counts = resumes.statusCounts(JobFilterSchema.parse(query));
    expect(counts).toMatchObject({
      place: 2,
      person_exclusion: 1,
      write_failed: 1,
      unverified: 1,
      writing: 1,
      needs_you: 1,
      ready: 1,
      uncertain: 1,
      apply_failed: 1,
      stopped: 1,
      resume_ready: 1,
      can_apply: 4,
    });
    for (const [shortlistStatus, count] of Object.entries(counts)) {
      const filter = JobFilterSchema.parse({
        stage: "shortlisted",
        shortlistStatus,
      });
      expect(store.countJobs(filter)).toBe(count);
      expect(store.listJobs(filter).rows).toHaveLength(count);
    }
    expect(store.listJobs({ ...query, text: "Berlin" }).total).toBe(1);
    const moved = store.moveJobs({
      selection: { filter: JobFilterSchema.parse(query), except: [4] },
      to: "hidden",
    });
    expect(moved.moved).toBe(1);
    expect(store.getJob(3)?.stage).toBe("hidden");
    expect(store.countJobs(JobFilterSchema.parse(query))).toBe(1);
    store.undoMove(moved.moveId!);
    expect(store.countJobs(JobFilterSchema.parse(query))).toBe(2);
    const a = createApplicationStore(store);
    const queued = a.applyJobs({
      selection: {
        filter: JobFilterSchema.parse({
          stage: "shortlisted",
          shortlistStatus: "unverified",
        }),
        except: [],
      },
      bulk: true,
    });
    expect(queued.queuedJobIds).toEqual([5]);
    expect(
      store.countJobs({ stage: "shortlisted", shortlistStatus: "unverified" }),
    ).toBe(0);
    expect(
      store.countJobs({ stage: "shortlisted", shortlistStatus: "applying" }),
    ).toBe(1);
  });

  it("keeps a linked job on page one without changing the filter, count or remaining order", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 17 }, (_, i) => found(i + 1)),
    });
    const firstJobId = added[0]!;
    for (const limit of [1, 4, 17]) {
      const query = { stage: "found", firstJobId, limit } as const;
      const all: number[] = [];
      let cursor: string | null = null;
      do {
        const page = store.listJobs({ ...query, cursor });
        expect(page.rows.length).toBeLessThanOrEqual(limit);
        expect(page.total).toBe(17);
        all.push(...page.rows.map((row) => row.id));
        cursor = page.nextCursor;
        expect(all.length).toBeLessThanOrEqual(17);
      } while (cursor);
      expect(all).toEqual([firstJobId, ...added.slice(1).reverse()]);
    }
    const filtered = store.listJobs({
      stage: "found",
      text: "Berlin",
      firstJobId,
    });
    expect(filtered.total).toBe(8);
    expect(filtered.rows.some((row) => row.id === firstJobId)).toBe(false);
    store.setStage([firstJobId], "shortlisted");
    expect(
      store.listJobs({ stage: "found", firstJobId }).rows.map((row) => row.id),
    ).toEqual(added.slice(1).reverse());
  });

  it("reads every other saved employer/title match in one indexed detail query, outside Fit", () => {
    const store = open();
    const title = "Lead Software Engineer";
    const roles = Array.from({ length: 21 }, (_, i) =>
      found(i + 1, {
        title,
        company: i % 2 ? "Acme Ltd" : "Acme",
        location: `Region ${i + 1}`,
      }),
    );
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        ...roles,
        found(22, { title, company: "Elsewhere" }),
        found(23, { title: title + " II", company: "Acme" }),
      ],
    });
    expect(added).toHaveLength(23);
    const id = added[0]!;
    const other = added[1]!;
    store.setFit([
      { id: other, score: 0, summary: "Saved", reasons: [], gaps: [] },
    ]);
    store.moveJobs({ selection: { ids: [other] }, to: "hidden" });
    const calls: string[] = [];
    const read = (query: string) => {
      calls.push(query);
      return store.sql(query);
    };
    const fit = getJob(read, id, true);
    expect(fit).toEqual(store.getJobForFit(id));
    expect(fit).not.toBeNull();
    expect(fit).not.toHaveProperty("relatedPostings");
    expect(calls.join(" ")).not.toContain("job_keys");
    const fitQueries = calls.length;
    calls.length = 0;
    const detail = getJob(read, id);
    // The detail adds the related postings and the earlier applications, one query each.
    expect(calls).toHaveLength(fitQueries + 2);
    const lookup = calls.find((query) => query.includes("job_keys"));
    const plan = store.sql(`EXPLAIN QUERY PLAN ${lookup}`).all("a", "b", id);
    expect(plan.map((step) => step.detail)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/SEARCH job_keys USING PRIMARY KEY/),
        expect.stringMatching(/SEARCH jobs USING INTEGER PRIMARY KEY/),
      ]),
    );
    const { relatedPostings, ...base } = JobDetailSchema.parse(detail);
    expect(base).toEqual(fit);
    expect(relatedPostings).toEqual(
      roles.slice(1).map(({ title, company, location, url }, i) => ({
        id: added[i + 1],
        title,
        company,
        location,
        url,
        stage: i === 0 ? "hidden" : "found",
        fitScore: i === 0 ? 0 : null,
      })),
    );
    expect(store.getJob(id)).toEqual(detail);
    expect(store.getJob(added[21]!)).not.toHaveProperty("relatedPostings");
  });

  it("reviews actual sightings once per saved job across pages, selection and site Undo", () => {
    const store = open();
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://other.example.test/jobs" });
    const other = sites.list().rows[0]!;
    const { added } = sites.batchManage({
      action: "add",
      sources: ["Alpha", "Beta", "Gamma"].map((label) => ({
        url: `https://${label.toLowerCase()}.example.test/jobs`,
        label,
      })),
    });
    const undo = sites.takeUndo();
    const sighting = (n: number, site: typeof other | (typeof added)[number]) =>
      found(n, {
        sourceId: String(site.id),
        sourceLabel: site.label,
        url: `${site.url}/${n}`,
        description: "C++ systems",
      });
    const [shared, unrelated] = store.saveFoundJobs({
      searchId: "older",
      jobs: [sighting(1, other), sighting(2, other)],
    }).added;
    const batch = store.saveFoundJobs({
      searchId: "batch",
      jobs: [
        sighting(1, added[0]!),
        sighting(1, added[1]!),
        sighting(3, added[2]!),
      ],
    });
    expect(batch.added).toHaveLength(1);
    const filter = JobFilterSchema.parse({
      stage: "found",
      review: "all",
      text: "C++",
      sourceIds: added.map((site) => String(site.id)),
    });
    const query = { ...filter, limit: 1 };
    expect(store.countJobs({ ...filter, sourceIds: [] })).toBe(0);
    expect(store.listJobs({ ...query, text: "missing" }).total).toBe(0);
    const first = store.listJobs(query);
    expect(first.total).toBe(2);
    expect(first.rows[0]?.id).toBe(batch.added[0]);
    expect(first.nextCursor).toBeTruthy();
    const second = store.listJobs({ ...query, cursor: first.nextCursor });
    expect(second.rows).toMatchObject([
      {
        id: shared,
        sourceLabel: other.label,
        matchingSourceLabels: ["Alpha", "Beta"],
      },
    ]);
    expect(second.nextCursor).toBeNull();
    expect(
      store.listJobs({ ...query, sourceIds: [String(added[1]!.id)] }).rows,
    ).toMatchObject([{ id: shared, matchingSourceLabels: ["Beta"] }]);
    sites.record(added[0]!.id, { health: "healthy" });
    expect(sites.undo(undo.undoId!).changed).toBe(3);
    expect(sites.list().rows.map((site) => site.id)).toEqual([other.id]);
    expect(store.countJobs(filter)).toBe(2);
    expect(
      store.previewSelectedFits({ filter, except: [shared!] }).ids,
    ).toEqual(batch.added);
    expect(
      store.moveJobs({ selection: { filter, except: [] }, to: "hidden" }).moved,
    ).toBe(2);
    expect(
      store.listJobs({ stage: "found" }).rows.map((row) => row.id),
    ).toEqual([unrelated]);
  });
  it("keeps posting dates separate from first sightings through paging, review counts and bulk moves", () => {
    const store = open();
    const since = "2026-10-01T00:00:00.000Z";
    const before = "2026-09-30T23:59:59.999Z";
    const oldSearch = store.saveFoundJobs({
      searchId: "initial",
      jobs: [found(90)],
    });
    const [first, second, undated, older] = store.saveFoundJobs({
      searchId: "last",
      jobs: [
        found(91, { postedAt: since }),
        found(92),
        found(93, { postedAt: null }),
        found(94, { postedAt: before }),
      ],
    }).added;
    const filter = JobFilterSchema.parse({
      stage: "found",
      searchId: "last",
      posted: { since },
    });
    const page = store.listJobs({ ...filter, limit: 1, sort: "posted" });
    expect(page.total).toBe(2);
    expect(page.rows[0]?.id).toBe(second);
    expect(page.nextCursor).toBeTruthy();
    expect(
      store
        .listJobs({ ...filter, sort: "posted", cursor: page.nextCursor })
        .rows.map((r) => r.id),
    ).toEqual([first]);
    expect(store.countJobs({ ...filter, searchId: null })).toBe(3);
    expect(
      store
        .listJobs({ ...filter, posted: { before: since } })
        .rows.map((r) => r.id),
    ).toEqual([older]);
    expect(
      store.listJobs({ ...filter, posted: "undated" }).rows.map((r) => r.id),
    ).toEqual([undated]);
    const review = { ...filter, review: "all" as const, text: "Listing" };
    expect(store.countJobs(review)).toBe(2);
    expect(
      store.previewSelectedFits({ filter: review, except: [second!] }).ids,
    ).toEqual([first]);
    expect(
      store.moveJobs({ selection: { filter, except: [] }, to: "hidden" }).moved,
    ).toBe(2);
    expect(
      store
        .listJobs({ stage: "found" })
        .rows.map((r) => r.id)
        .sort(),
    ).toEqual([...oldSearch.added, undated, older].sort());
  });

  it("repairs a crossed saved row on its own full reread, clears obsolete facts and apply keys, and keeps its stage", () => {
    const store = open();
    const wrongApply = "https://board.example.test/blog/applying";
    const [id] = store.saveFoundJobs({
      searchId: "old",
      jobs: [
        found(1, {
          title: "Interface Engineer",
          company: "First Employer",
          location: "Wrong country",
          description: "Second employer's unrelated duties",
          applyUrl: wrongApply,
          salaryText: "Wrong salary",
          seniority: "Wrong seniority",
          facts: { fullListingRead: true },
        }),
      ],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    store.setFit([
      { id: id!, score: 33, summary: "Wrong residency", reasons: [], gaps: [] },
    ]);
    const corrected = found(1, {
      title: "Interface Engineer",
      company: "First Employer",
      location: "Remote, Worldwide",
      description: "First employer's complete duties",
      applyUrl: "https://employer.example.test/forms/one",
      facts: { fullListingRead: true },
    });
    const saved = store.saveFoundJobs({ searchId: "new", jobs: [corrected] });
    expect(saved.merged).toEqual([id]);
    expect(saved.added).toEqual([]);
    expect(store.getJob(id!)).toMatchObject({
      stage: "shortlisted",
      location: corrected.location,
      description: corrected.description,
      applyUrl: corrected.applyUrl,
      salaryText: null,
      seniority: null,
      fitStale: false,
    });
    expect(store.findKnownUrls([wrongApply])).toEqual([]);
    store.saveFoundJobs({
      searchId: "newer",
      jobs: [{ ...corrected, applyUrl: null }],
    });
    expect(store.getJob(id!)?.applyUrl).toBeNull();
    expect(store.getJob(id!)?.sightings[0]?.applyUrl).toBeNull();
  });
  it("keeps complete posting provenance through merges and never replaces its body with a longer card", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [found(1, { description: "Card excerpt ".repeat(80) })],
    });
    store.saveFoundJobs({
      searchId: null,
      jobs: [
        found(1, {
          description: "The complete posting is shorter.",
          facts: { fullListingRead: true },
        }),
      ],
    });
    expect(store.getJob(added[0]!)?.facts.fullListingRead).toBe(true);
    expect(store.getJob(added[0]!)?.description).toBe(
      "The complete posting is shorter.",
    );
    store.saveFoundJobs({
      searchId: null,
      jobs: [found(1, { description: "Later card excerpt ".repeat(100) })],
    });
    store.releaseMemory();
    expect(store.getJob(added[0]!)?.facts.fullListingRead).toBe(true);
    expect(store.getJob(added[0]!)?.description).toBe(
      "The complete posting is shorter.",
    );
  });

  it("refreshes Fit when a later card supplies location evidence for a saved listing", () => {
    const store = open();
    const {
      added: [id],
    } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        found(1, {
          description: "Maintain APIs for a remote team.",
          facts: { fullListingRead: true },
        }),
      ],
    });
    store.setFit([
      { id: id!, score: 62, summary: "Earlier fit", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: null,
      jobs: [
        found(1, {
          description: "Remote team",
          facts: {
            listingLocation: "United States",
            listingCardText: "USA Only",
          },
        }),
      ],
    });
    expect(store.getJob(id!)).toMatchObject({
      description: "Maintain APIs for a remote team.",
      fitScore: 62,
      fitStale: true,
      facts: {
        fullListingRead: true,
        listingLocation: "United States",
        listingCardText: "USA Only",
      },
    });
  });

  it("tells where a job was first seen and why it sits in its stage, as getJob does", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "first",
      jobs: [
        found(1),
        found(2, { hiddenReason: "Closed: applications ended" }),
      ],
    });
    store.saveFoundJobs({
      searchId: "second",
      jobs: [
        found(1, {
          url: "https://other.example.test/jobs/1",
          sourceId: "other",
        }),
      ],
    });
    const origins = store.jobOrigins([...added, 999]);
    for (const id of added) {
      const job = store.getJob(id)!;
      expect(origins.get(id)).toEqual({
        sourceId: job.sightings[0]?.sourceId ?? null,
        stageNote: job.stageNote ?? null,
      });
    }
    expect(origins.has(999)).toBe(false);
  });

  it("gives its page cache back without losing anything", () => {
    const store = open();
    const { added } = store.saveFoundJobs({ searchId: "s", jobs: [found(1)] });
    store.releaseMemory();
    expect(store.getJob(added[0]!)?.title).toBe("Frontend Engineer 1");
  });

  it("recognizes saved listing aliases and hidden jobs before another search reads them", () => {
    const store = open();
    const first = found(1);
    const { added } = store.saveFoundJobs({ searchId: "first", jobs: [first] });
    const alias = found(1, {
      url: "https://other.example.test/jobs/abc",
      sourceId: "other",
      sourceJobId: "abc",
    });
    store.saveFoundJobs({ searchId: "second", jobs: [alias] });
    store.setStage(added, "hidden");
    const tracked = `${alias.url}?utm_campaign=repeat`;
    const fresh = "https://other.example.test/jobs/new";
    expect(store.findKnownUrls([first.url, tracked, fresh, first.url])).toEqual(
      [first.url, tracked],
    );
    expect(store.findKnownUrls([])).toEqual([]);
  });

  it("adds only new jobs when a search runs again and merges a job listed on two sites", () => {
    const store = open();
    const first = store.saveFoundJobs({
      searchId: "s1",
      jobs: [found(1), found(2), found(3)],
    });
    expect(first.added).toHaveLength(3);

    const again = store.saveFoundJobs({
      searchId: "s2",
      jobs: [
        found(1, { url: "https://board.example.test/jobs/1/" }),
        found(2),
        found(4),
        // The same job on another site: same title, employer and place.
        found(3, {
          url: "https://other.example.test/postings/abc",
          sourceId: "other",
          sourceLabel: "Other Board",
          sourceJobId: "abc",
          description: "Listing 3, with the longer text the other site shows.",
        }),
      ],
    });
    expect(again.added).toHaveLength(1);
    expect(again.merged).toHaveLength(3);
    expect(store.stageCounts().found).toBe(4);

    const merged = store.getJob(first.added[2]!);
    expect(merged?.sourceCount).toBe(2);
    expect(merged?.sightings.map((s) => s.sourceLabel)).toEqual([
      "Example Board",
      "Other Board",
    ]);
    expect(merged?.description).toContain("longer text");
    expect(merged?.searchId).toBe("s1");
  });

  it("saves a job the search did not keep as hidden, with its reason, and knows its link", () => {
    const store = open();
    const result = store.saveFoundJobs({
      searchId: "s1",
      jobs: [found(1), found(2, { hiddenReason: "Asks for a pilot licence" })],
    });
    expect(result.added).toHaveLength(1);
    expect(result.hidden).toHaveLength(1);
    const hidden = store.listJobs({ stage: "hidden" }).rows[0];
    expect(hidden?.stageNote).toBe("Asks for a pilot licence");
    expect(
      store.findKnownUrls([
        "https://board.example.test/jobs/2/",
        "https://board.example.test/jobs/9",
      ]),
    ).toEqual(["https://board.example.test/jobs/2/"]);
    // Showing it again clears the reason; Undo brings it back.
    const shown = store.moveJobs({
      selection: { ids: result.hidden },
      to: "found",
    });
    expect(store.getJob(result.hidden[0]!)?.stageNote).toBe(null);
    store.undoMove(shown.moveId!);
    expect(store.getJob(result.hidden[0]!)?.stageNote).toBe(
      "Asks for a pilot licence",
    );
  });

  it("keeps two openings with the same title on one site apart", () => {
    const store = open();
    const result = store.saveFoundJobs({
      searchId: null,
      jobs: [
        found(1, { title: "Designer", company: "Acme", location: "Remote" }),
        found(2, { title: "Designer", company: "Acme", location: "Remote" }),
      ],
    });
    expect(result.added).toHaveLength(2);
  });

  it("never brings a hidden job back, and Undo puts each job where it was", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [found(1), found(2), found(3), found(4)],
    });
    const [a, b, c, d] = added as [number, number, number, number];

    store.moveJobs({ selection: { ids: [a] }, to: "shortlisted" });
    const hide = store.moveJobs({
      selection: {
        filter: {
          stage: "found",
          searchId: null,
          minFit: null,
          text: "",
          workModes: [],
        },
        except: [d],
      },
      to: "hidden",
    });
    expect(hide.moved).toBe(2);
    expect(hide.counts).toMatchObject({ found: 1, hidden: 2, shortlisted: 1 });

    // A repeat search sees the hidden jobs again and leaves them hidden.
    const again = store.saveFoundJobs({
      searchId: "s2",
      jobs: [found(2), found(3)],
    });
    expect(again.added).toEqual([]);
    expect(store.stageCounts().hidden).toBe(2);

    const undone = store.undoMove(hide.moveId!);
    expect(undone.moved).toBe(2);
    expect(undone.counts).toMatchObject({
      found: 3,
      hidden: 0,
      shortlisted: 1,
    });
    expect(store.getJob(b)?.stage).toBe("found");
    expect(store.getJob(c)?.stage).toBe("found");

    // Moving back out of Shortlisted is one more move.
    store.moveJobs({ selection: { ids: [a] }, to: "found" });
    expect(store.stageCounts()).toMatchObject({ found: 4, shortlisted: 0 });
  });

  it("moves an approved job back to Find jobs, and Undo makes it approved again", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [found(1), found(2)],
    });
    const [a, b] = added as [number, number];
    store.setStage([a, b], "resume");
    for (const id of [a, b])
      store
        .sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, approved_at, pdf_path)
           VALUES (?, 'tailored', 'ready', 1, 1, ?)`,
        )
        .run(id, `C:/generated/${id}/resume.pdf`);
    // Apply had started on b and was stopped.
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
         VALUES (?, 'confirm_before_submit', 'stopped', 1, 1)`,
      )
      .run(b);
    const approval = (id: number) =>
      store
        .sql("SELECT approved_at, pdf_path FROM resumes WHERE job_id = ?")
        .get(id) as { approved_at: number | null; pdf_path: string | null };

    const back = store.moveJobs({ selection: { ids: [a, b] }, to: "found" });
    expect(back.moved).toBe(2);
    expect(back.counts).toMatchObject({ found: 2, resume: 0 });

    store.undoMove(back.moveId!);
    expect(store.getJob(a)?.stage).toBe("resume");
    expect(store.getJob(b)?.stage).toBe("resume");
    expect(approval(a)).toEqual({
      approved_at: 1,
      pdf_path: `C:/generated/${a}/resume.pdf`,
    });

    // Back in Find jobs and shortlisted again, the resume waits for review.
    store.moveJobs({ selection: { ids: [a] }, to: "found" });
    store.moveJobs({ selection: { ids: [a] }, to: "shortlisted" });
    expect(approval(a)).toEqual({ approved_at: null, pdf_path: null });
  });

  it("leaves a job that moved on since a move where it is when that move is undone", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [found(1), found(2), found(3)],
    });
    const [approved, hidden, other] = added as [number, number, number];
    store.setStage([approved], "resume");
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, approved_at, pdf_path)
         VALUES (?, 'tailored', 'ready', 1, 1, 'C:/generated/resume.pdf')`,
      )
      .run(approved);

    // Approved, back to Find jobs (A), shortlisted again, which clears the
    // approval, and back to Find jobs (C). Undoing A must not make it
    // approved again without an approval.
    const a = store.moveJobs({ selection: { ids: [approved] }, to: "found" });
    store.moveJobs({ selection: { ids: [approved] }, to: "shortlisted" });
    store.moveJobs({ selection: { ids: [approved] }, to: "found" });
    expect(store.undoMove(a.moveId!).moved).toBe(0);
    expect(store.getJob(approved)?.stage).toBe("found");

    // Hidden, shown, hidden again: undoing the first hide changes nothing.
    const firstHide = store.moveJobs({
      selection: { ids: [hidden, other] },
      to: "hidden",
    });
    store.moveJobs({ selection: { ids: [hidden] }, to: "found" });
    store.moveJobs({ selection: { ids: [hidden] }, to: "hidden" });
    const undone = store.undoMove(firstHide.moveId!);
    expect(undone.moved).toBe(1);
    expect(store.getJob(hidden)?.stage).toBe("hidden");
    expect(store.getJob(other)?.stage).toBe("found");
  });

  it("never undoes a job back into Approved without its approval", () => {
    const store = open();
    const { added } = store.saveFoundJobs({ searchId: "s1", jobs: [found(1)] });
    const [id] = added as [number];
    store.setStage([id], "resume");
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, approved_at, pdf_path)
         VALUES (?, 'tailored', 'ready', 1, 1, 'C:/generated/resume.pdf')`,
      )
      .run(id);

    // Approved, back to Find jobs (A), shortlisted again, which clears the
    // approval (B), back to Find jobs (C); then Undo C, B and A in order.
    const a = store.moveJobs({ selection: { ids: [id] }, to: "found" });
    const b = store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    const c = store.moveJobs({ selection: { ids: [id] }, to: "found" });
    expect(store.undoMove(c.moveId!).moved).toBe(1);
    expect(store.undoMove(b.moveId!).moved).toBe(1);
    expect(store.undoMove(a.moveId!).moved).toBe(0);

    expect(store.getJob(id)?.stage).toBe("found");
    expect(
      createApplicationStore(store).applyJobs({ selection: { ids: [id] } }),
    ).toMatchObject({ queued: 0, unchanged: 0, notReady: 1 });
  });

  it("undoes a move again once a later move of its jobs is undone", () => {
    const store = open();
    const { added } = store.saveFoundJobs({ searchId: "s1", jobs: [found(1)] });
    const [id] = added as [number];
    const hide = store.moveJobs({ selection: { ids: [id] }, to: "hidden" });
    const show = store.moveJobs({ selection: { ids: [id] }, to: "found" });
    store.undoMove(show.moveId!);
    expect(store.undoMove(hide.moveId!).moved).toBe(1);
    expect(store.getJob(id)?.stage).toBe("found");
  });

  it("pages through a stage in fit order with filters and counts", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "s1",
      jobs: Array.from({ length: 25 }, (_, i) => found(i + 1)),
    });
    store.setFit(
      added.slice(0, 10).map((id, i) => ({
        id,
        score: 50 + i,
        summary: `Fit ${i}`,
        reasons: [],
        gaps: [],
      })),
    );

    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page = store.listJobs({ stage: "found", limit: 7, cursor });
      expect(page.total).toBe(25);
      seen.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(25);
    expect(seen[0]).toBe(added[9]);

    // A numeric fit floor contains assessed jobs only.
    const strong = store.listJobs({ stage: "found", minFit: 55, limit: 6 });
    expect(strong.rows.map((row) => row.fitScore)).toEqual([
      59, 58, 57, 56, 55,
    ]);
    expect(strong.total).toBe(5);

    const remote = store.listJobs({ stage: "found", workModes: ["remote"] });
    expect(remote.total).toBe(13);
    const text = store.listJobs({ stage: "found", text: "engineer 12" });
    expect(text.rows.map((row) => row.title)).toEqual(["Frontend Engineer 12"]);
  });

  it("counts a whole stage exactly and caps only filtered counts", () => {
    const store = open();
    store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 1005 }, (_, i) => found(i + 1)),
    });
    expect(store.listJobs({ stage: "found" })).toMatchObject({
      total: 1005,
      totalCapped: false,
    });
    expect(store.listJobs({ stage: "found", text: "frontend" })).toMatchObject({
      total: 1000,
      totalCapped: true,
    });
    // Select all asks for the exact number past the cap.
    expect(store.countJobs({ stage: "found", text: "frontend" })).toBe(1005);
    expect(store.countJobs({ stage: "found" })).toBe(1005);
    expect(store.countJobs({ stage: "hidden", text: "frontend" })).toBe(0);
  });

  it("counts the scored jobs under a fit floor with the rest of the filter", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 12 }, (_, i) =>
        found(i + 1, i < 6 ? {} : { title: `Data Analyst ${i + 1}` }),
      ),
    });
    // Scores 10, 20, … 110 capped at 100; the last two stay unscored.
    store.setFit(
      added.slice(0, 10).map((id, i) => ({
        id,
        score: Math.min(100, (i + 1) * 10),
        summary: "",
        reasons: [],
        gaps: [],
      })),
    );
    expect(store.listJobs({ stage: "found" })).toMatchObject({
      belowFloor: null,
      belowFloorCapped: false,
    });
    // 10–50 sit under 60; unscored jobs are not below it.
    expect(store.countJobs({ stage: "found", minFit: 0 })).toBe(10);
    expect(store.countJobs({ stage: "found", minFit: 60 })).toBe(5);
    expect(store.listJobs({ stage: "found", minFit: 0 }).belowFloor).toBe(0);
    expect(store.listJobs({ stage: "found", minFit: 60 }).belowFloor).toBe(5);
    // The text filter applies: only the engineers (10–60) count.
    expect(
      store.listJobs({ stage: "found", minFit: 60, text: "engineer" })
        .belowFloor,
    ).toBe(5);
    expect(
      store.listJobs({ stage: "found", minFit: 60, text: "analyst" })
        .belowFloor,
    ).toBe(0);
    expect(
      store.listJobs({ stage: "found", minFit: 60, workModes: ["remote"] })
        .belowFloor,
    ).toBe(3);
  });

  it("pages a fit floor and work modes in every order, below and past the count cap", () => {
    const store = open();
    const modes = [["remote"], ["hybrid"], ["remote", "hybrid"], ["onsite"]];
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 1010 }, (_, i) =>
        found(i + 1, {
          workModes: modes[i % 4] as FoundJob["workModes"],
          postedAt: new Date(Date.UTC(2026, 8, 1 + (i % 40))).toISOString(),
        }),
      ),
    });
    // Every seventh job stays unscored.
    store.setFit(
      added
        .filter((_, i) => i % 7 !== 0)
        .map((id, i) => ({
          id,
          score: 30 + (i % 70),
          summary: `Fit ${i}`,
          reasons: [],
          gaps: [],
        })),
    );
    const rows = store
      .sql(
        `SELECT id, work_modes, fit_score,
                CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END AS fresh_at,
                found_at, posted_at, stage_at
         FROM jobs`,
      )
      .all() as Record<string, number>[];
    const order = {
      best_fit: ["fit_score", "fresh_at", "found_at", "id"],
      newest: ["found_at", "id"],
      posted: ["posted_at", "found_at", "id"],
      recent: ["stage_at", "id"],
    } as const;
    const filters: { minFit?: number; workModes?: WorkMode[] }[] = [
      { minFit: 60 },
      { minFit: 20 },
      { workModes: ["hybrid"] },
      { workModes: ["remote"], minFit: 90 },
    ];
    for (const filter of filters) {
      const mask = toWorkModeMask(filter.workModes ?? []);
      const want = rows.filter(
        (row) =>
          (filter.minFit === undefined || row.fit_score! >= filter.minFit) &&
          (mask === 0 || (row.work_modes! & mask) !== 0),
      );
      for (const sort of Object.keys(order) as (keyof typeof order)[]) {
        const expected = [...want]
          .sort((a, b) => {
            for (const column of order[sort])
              if (a[column] !== b[column]) return b[column]! - a[column]!;
            return 0;
          })
          .map((row) => row.id);
        const seen: number[] = [];
        let cursor: string | null = null;
        do {
          const page = store.listJobs({
            stage: "found",
            ...filter,
            sort,
            limit: 200,
            cursor,
          });
          expect(page.total, `${sort} ${JSON.stringify(filter)}`).toBe(
            Math.min(expected.length, 1000),
          );
          seen.push(...page.rows.map((row) => row.id));
          cursor = page.nextCursor;
        } while (cursor);
        expect(seen, `${sort} ${JSON.stringify(filter)}`).toEqual(expected);
      }
    }
  });

  it("reads a filtered page and count from index ranges, never the whole stage", () => {
    const store = open();
    const plan = (query: { sql: string; params: unknown[] }) =>
      (
        store
          .sql(`EXPLAIN QUERY PLAN ${query.sql}`)
          .all(...(query.params as number[])) as { detail: string }[]
      ).map((row) => row.detail);
    const filters: { minFit?: number; workModes?: WorkMode[] }[] = [
      { minFit: 60 },
      { workModes: ["flexible"] },
      { workModes: ["remote", "hybrid"], minFit: 60 },
    ];
    for (const filter of filters) {
      for (const sort of ["best_fit", "newest", "posted", "recent"] as const) {
        const query = JobListQuerySchema.parse({
          stage: "found",
          ...filter,
          sort,
        });
        const label = `${sort} ${JSON.stringify(filter)}`;
        for (const detail of [
          ...plan(jobPageSql(query, 0)),
          ...plan(jobCountSql(query)),
          ...(filter.minFit === undefined ? [] : plan(belowFloorSql(query)!)),
        ].filter((line) => line.includes(" USING "))) {
          // Each range reads only jobs it keeps: the filter is in the index search.
          expect(detail, label).toMatch(
            /\(stage=\? AND (work_modes|fit_score)/,
          );
        }
        if (sort === "best_fit" || filter.minFit === undefined)
          expect(plan(jobPageSql(query, 0)).join("\n"), label).not.toContain(
            "TEMP B-TREE",
          );
      }
    }
  });

  it("tells listeners which stages changed", () => {
    const store = open();
    const changes: JobChange[] = [];
    store.onChange((change) => changes.push(change));
    const { added } = store.saveFoundJobs({ searchId: "s1", jobs: [found(1)] });
    store.moveJobs({ selection: { ids: added }, to: "hidden" });
    expect(changes.map((c) => [c.cause, c.stages.sort()])).toEqual([
      ["found", ["found"]],
      ["move", ["found", "hidden"]],
    ]);
  });

  it("passes an AI account change to listeners though it moves no stage", () => {
    const store = open();
    const changes: JobChange[] = [];
    store.onChange((change) => changes.push(change));
    // A stage-less application change carries nothing and is dropped; the
    // account's own change is what Needs you, its badge and Home listen to.
    store.notify({ cause: "application", stages: [], ids: [], searchId: null });
    store.notify({ cause: "ai_account", stages: [], ids: [], searchId: null });
    expect(changes.map((change) => change.cause)).toEqual(["ai_account"]);
  });

  it("keeps an interrupted search running with its counts for restart recovery", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "job-store-"));
    const file = path.join(dir, "jobs.sqlite");
    try {
      const store = openJobStore(file);
      const search = store.searches.start(
        {
          depth: "quick",
          sites: { all: true, except: [] },
          picky: "balanced",
          postedWithin: "month",
          note: "",
        },
        3,
      );
      store.searches.count(search.id, { found: 5, added: 4, merged: 1 });
      store.searches.count(search.id, { sourcesDone: 1, added: 2 });
      expect(store.searches.latest()).toMatchObject({
        state: "running",
        sourcesTotal: 3,
        sourcesDone: 1,
        found: 5,
        added: 6,
        merged: 1,
      });
      store.close();
      const reopened = openJobStore(file);
      expect(reopened.searches.get(search.id)).toMatchObject({
        state: "running",
        finishedAt: null,
        sourcesDone: 1,
        added: 6,
      });
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts a file from before the store kept its data over", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "job-store-"));
    const file = path.join(dir, "jobs.sqlite");
    try {
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE saved_jobs (id TEXT); PRAGMA user_version = 5;");
      old.close();
      const store = openJobStore(file);
      store.saveFoundJobs({ searchId: null, jobs: [found(1)] });
      expect(store.stageCounts().found).toBe(1);
      store.close();
      const reopened = openJobStore(file);
      expect(reopened.stageCounts().found).toBe(1);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the jobs in a file a newer build wrote", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "job-store-"));
    const file = path.join(dir, "jobs.sqlite");
    try {
      const store = openJobStore(file);
      store.saveFoundJobs({ searchId: null, jobs: [found(1), found(2)] });
      store.close();
      const newer = new DatabaseSync(file);
      newer.exec(
        "PRAGMA user_version = 99; CREATE TABLE later_notes (id INTEGER)",
      );
      newer.close();
      const reopened = openJobStore(file);
      expect(reopened.stageCounts().found).toBe(2);
      reopened.close();
      const check = new DatabaseSync(file);
      expect(check.prepare("PRAGMA user_version").get()).toEqual({
        user_version: 99,
      });
      check.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it("numeric floors share assessed-only paging, counts and filtered bulk selection", () => {
  const store = open();
  const { added } = store.saveFoundJobs({
    searchId: "s",
    jobs: [found(1), found(2), found(3)],
  });
  store.setFit([
    { id: added[0]!, score: 80, summary: "Strong", reasons: [], gaps: [] },
    { id: added[1]!, score: 30, summary: "Low", reasons: [], gaps: [] },
  ]);
  const page = store.listJobs({ stage: "found", minFit: 65, limit: 1 });
  expect(page.total).toBe(1);
  expect(page.nextCursor).toBeNull();
  expect(page.rows.map((row) => row.id)).toEqual([added[0]]);
  store.moveJobs({
    selection: {
      filter: JobListQuerySchema.parse({ stage: "found", minFit: 65 }),
      except: [],
    },
    to: "hidden",
  });
  expect(store.getJob(added[2]!)?.stage).toBe("found");
});

it("keeps a fit's short reason beside its summary, for narrow rows", () => {
  const store = open();
  const { added } = store.saveFoundJobs({
    searchId: "s",
    jobs: [found(1), found(2), found(3), found(4)],
  });
  store.setFit([
    {
      id: added[0]!,
      score: 70,
      summary: "Fewer frontend duties than you want; mostly backend services.",
      short: "Less frontend than you want",
      reasons: [],
      gaps: [],
    },
    // An older fit with no short form.
    { id: added[1]!, score: 80, summary: "Strong", reasons: [], gaps: [] },
    // A short form with no summary to stand for is not kept.
    {
      id: added[2]!,
      score: 60,
      summary: "",
      short: "Odd",
      reasons: [],
      gaps: [],
    },
    // A short form over the length the model aims for stays as written.
    {
      id: added[3]!,
      score: 62,
      summary: "Java architecture is required and your background is .NET.",
      short: "Java architecture required; .NET background only",
      reasons: [],
      gaps: [],
    },
  ]);
  const rows = new Map(
    store.listJobs({ stage: "found" }).rows.map((row) => [row.id, row]),
  );
  expect(rows.get(added[0]!)?.fitShort).toBe("Less frontend than you want");
  expect(rows.get(added[1]!)?.fitShort).toBeNull();
  expect(rows.get(added[2]!)?.fitShort).toBeNull();
  expect(rows.get(added[3]!)?.fitShort).toBe(
    "Java architecture required; .NET background only",
  );
});

it("age restoration leaves person hides and closed listings hidden and clears obsolete notes", () => {
  const store = open();
  const { hidden } = store.saveFoundJobs({
    searchId: "s",
    jobs: [
      found(1, { hiddenReason: "Old", hideOwner: "age_retention" }),
      found(2, { hiddenReason: "Old", hideOwner: "person" }),
      found(3, {
        hiddenReason: "Closed: applications ended",
        hideOwner: "closed_listing",
      }),
    ],
  });
  expect(store.restoreAgeHidden(null)).toBe(1);
  expect(store.getJob(hidden[0]!)?.stageNote).toBeNull();
  expect(hidden.slice(1).map((id) => store.getJob(id)?.stage)).toEqual([
    "hidden",
    "hidden",
  ]);
});

it("fit summary groups structured limits only among scored below-floor found jobs", () => {
  const store = open();
  const ids = store.saveFoundJobs({
    searchId: "s",
    jobs: [found(1), found(2), found(3)],
  }).added;
  store.setFit(
    ids.slice(0, 2).map((id) => ({
      id,
      score: 40,
      summary: "Permission unknown",
      reasons: [],
      gaps: [],
      limit: { kind: "eligibility_unconfirmed", countries: ["DE"] },
    })),
  );
  expect(store.fitSummary(65)).toEqual({
    total: 2,
    checking: 1,
    limits: [{ kind: "eligibility_unconfirmed", countries: ["DE"], count: 2 }],
  });
});

it("duplicates within a search differ from jobs saved before it", () => {
  const store = open();
  const first = store.saveFoundJobs({ searchId: "first", jobs: [found(1)] });
  const duplicate = store.saveFoundJobs({
    searchId: "first",
    jobs: [
      found(1, {
        sourceId: "other",
        url: "https://other.test/one",
        sourceJobId: "a",
      }),
    ],
  });
  expect(duplicate.merged).toEqual(first.added);
  expect(duplicate.alreadySaved).toEqual([]);
  const later = store.saveFoundJobs({ searchId: "later", jobs: [found(1)] });
  expect(later.alreadySaved).toEqual(first.added);
});

it.each([
  ["#/jobs/123", "#/jobs/456"],
  ["#!/roles/a", "#!/roles/b"],
])("keeps hash-routed postings distinct (%s and %s)", (first, second) => {
  const store = open();
  const base = "https://board.example.test/";
  const urls = [base + first, base + second];
  const jobs = urls.map((url, index) =>
    found(index + 1, {
      sourceJobId: null,
      url,
    }),
  );
  expect(
    normalizeUrl(`${base}?view=public&utm_source=feed${first}?tab=Details`),
  ).toBe(`board.example.test/?view=public${first}?tab=Details`);
  const saved = store.saveFoundJobs({ searchId: "first", jobs });
  expect(saved.added).toHaveLength(2);
  expect(store.findKnownUrls([base, ...urls])).toEqual(urls);
  const repeat = store.saveFoundJobs({
    searchId: "repeat",
    jobs: jobs.map((job) => ({
      ...job,
      url: job.url.replace("#", "?utm_source=feed#"),
    })),
  });
  expect(repeat.added).toEqual([]);
  expect(repeat.merged).toEqual(saved.added);
});

it("strips ordinary anchors from posting keys", () => {
  const store = open();
  const url = "https://board.example.test/jobs/123";
  const posting = found(1, { sourceJobId: null });
  const first = store.saveFoundJobs({
    searchId: "first",
    jobs: [{ ...posting, url: `${url}#section` }],
  });
  expect(normalizeUrl(`${url}#section`)).toBe("board.example.test/jobs/123");
  const repeat = store.saveFoundJobs({
    searchId: "repeat",
    jobs: [{ ...posting, url: `${url}#apply` }],
  });
  expect(repeat.merged).toEqual(first.added);
});

it("deduplicates postings whose URLs or apply_urls differ only by path casing, trailing /application, or tracking params", () => {
  const store = open();
  const uuid = "35813150-a851-4821-b732-a037b4e6c4fe";
  const first = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      found(1, {
        title: "Forward Deployed Engineer",
        company: "ElevenLabs",
        location: "Remote, Europe",
        url: `https://jobs.example.test/elevenlabs/${uuid}`,
        applyUrl: `https://jobs.example.test/elevenlabs/${uuid}`,
        sourceId: "source-a",
        sourceLabel: "Source A",
        sourceJobId: "a-1",
      }),
    ],
  });
  expect(first.added).toHaveLength(1);

  const variantApply = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      found(2, {
        title: "Forward Deployed Engineer (EU)",
        company: "ElevenLabs",
        location: "Berlin, Germany",
        url: "https://aggregator.example.test/listings/elevenlabs-fde",
        applyUrl: `https://jobs.example.test/ElevenLabs/${uuid.toUpperCase()}/application?utm_source=aggregator&ref=home&source=feed&gh_src=abc123`,
        sourceId: "source-b",
        sourceLabel: "Source B",
        sourceJobId: "b-1",
      }),
    ],
  });
  expect(variantApply.added).toEqual([]);
  expect(variantApply.merged).toEqual(first.added);
  expect(variantApply.alreadySaved).toEqual(first.added);

  const variantDirect = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      found(3, {
        title: "Forward Deployed Engineer",
        company: "ElevenLabs",
        location: "Remote, Europe",
        url: `https://jobs.example.test/ElevenLabs/${uuid}/application/?utm_medium=social`,
        applyUrl: null,
        sourceId: "source-c",
        sourceLabel: "Source C",
        sourceJobId: "c-1",
      }),
    ],
  });
  expect(variantDirect.added).toEqual([]);
  expect(variantDirect.merged).toEqual(first.added);
  expect(store.stageCounts().found).toBe(1);
  expect(
    store.findKnownUrls([
      `https://jobs.example.test/ElevenLabs/${uuid}/application?utm_source=email`,
      `https://jobs.example.test/elevenlabs/${uuid}`,
    ]),
  ).toEqual([
    `https://jobs.example.test/ElevenLabs/${uuid}/application?utm_source=email`,
    `https://jobs.example.test/elevenlabs/${uuid}`,
  ]);
});

it("searchPalette matches FTS5 listJobs exactly across selective, broad ASCII, unicode, and sparse-stage queries", () => {
  const store = open();
  const stages = [
    "found",
    "shortlisted",
    "resume",
    "applied",
    "hidden",
  ] as const;
  const jobs = Array.from({ length: 340 }, (_, index) => {
    const n = index + 1;
    const isCafe = n === 339;
    const isSparse = n === 340;
    return found(n, {
      title: isCafe
        ? "Café Platform Engineer"
        : isSparse
          ? "C++ Systems Architect"
          : n % 2 === 0
            ? `Frontend Engineer ${n}`
            : `Backend Engineer ${n}`,
      company: isCafe ? "Zürich Labs" : `Acme_${n % 7}`,
      location:
        n % 4 === 0
          ? "Berlin, Germany"
          : n % 4 === 1
            ? "Remote"
            : "Lisbon, Portugal",
    });
  });
  const saved = store.saveFoundJobs({ searchId: null, jobs });
  store.setFit(
    saved.ids.map((id, idx) => ({
      id,
      score: idx === 339 ? 15 : 20 + ((idx * 17) % 80),
      summary: "fit",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage(saved.ids.slice(200, 230), "shortlisted");
  store.setStage(saved.ids.slice(230, 260), "resume");
  store.setStage(saved.ids.slice(260, 290), "applied");
  store.setStage(saved.ids.slice(290, 338), "hidden");

  // Give one resume-stage job an active application state.
  const resumeId = saved.ids[235]!;
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at)
       VALUES (?, 'confirm_before_submit', 'needs_you', 1, 1000, 1000)`,
    )
    .run(resumeId);

  const expectedFor = (query: string, perStage = 8) =>
    stages.flatMap((stage) =>
      store
        .listJobs({ stage, text: query, sort: "best_fit", limit: perStage })
        .rows.map((row) => ({
          id: row.id,
          stage: row.stage,
          title: row.title,
          company: row.company,
          location: row.location,
        })),
    );

  // Broad ASCII (> 256 FTS hits), multi-word cross-column, underscore separator,
  // selective (0 hits & 1 hit), diacritic/unicode, and punctuation queries.
  for (const query of [
    "Engineer",
    "En",
    "Frontend Berlin",
    "Acme",
    "Settings",
    "Cafe",
    "Zurich",
    "C++",
    "Systems",
  ]) {
    const actual = store.searchPalette(query, 8);
    expect(
      actual.map(({ id, stage, title, company, location }) => ({
        id,
        stage,
        title,
        company,
        location,
      })),
    ).toEqual(expectedFor(query, 8));
  }

  const resumeMatch = store
    .searchPalette("Engineer", 50)
    .find((row) => row.id === resumeId);
  // It says it waits on the person, and no question is open on it.
  expect(resumeMatch?.applicationReason).toBe("nothing_open");
});

it("excludes shortlisted jobs already handled by Apply from shortlistedToReview while keeping valid review work", () => {
  const store = open();
  const [directId, reviewId, aggressiveId] = store.saveFoundJobs({
    searchId: "s-review",
    jobs: [found(1), found(2), found(3)],
  }).added;
  expect(directId).toBeDefined();
  expect(reviewId).toBeDefined();
  expect(aggressiveId).toBeDefined();
  store.moveJobs({
    selection: { ids: [directId!, reviewId!, aggressiveId!] },
    to: "shortlisted",
  });

  const now = Date.now();
  store
    .sql(
      `INSERT INTO resumes (job_id, level, state, updated_at)
       VALUES (?, 'original', 'ready', ?), (?, 'original', 'ready', ?), (?, 'aggressive', 'ready', ?)`,
    )
    .run(directId!, now, reviewId!, now, aggressiveId!, now);

  // Before Apply starts, every shortlisted job is still to review.
  expect(store.stageCounts()).toEqual({
    found: 0,
    hidden: 0,
    shortlisted: 3,
    resume: 0,
    applied: 0,
  });

  // Apply starts on directId (unapproved Original), while reviewId stays unapplied
  // and aggressiveId awaits mandatory Aggressive resume approval.
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
       VALUES (?, 'autonomous_submit', 'running', ?, ?)`,
    )
    .run(directId!, now, now);
  expect(store.stageCounts()).toEqual({
    found: 0,
    hidden: 0,
    shortlisted: 3,
    shortlistedToReview: 2,
    resume: 0,
    applied: 0,
  });

  const setApplication = (
    update: readonly [string, string | null, string | null, number],
  ) =>
    store
      .sql(
        `UPDATE applications
         SET state = ?, disposition = ?, error = ?, posting_closed = ?, updated_at = ?
         WHERE job_id = ?`,
      )
      .run(update[0], update[1], update[2], update[3], now + 1, directId!);

  // Held in Needs you, Ready to send, Uncertain (with and without receipt check),
  // AI access wait, and a closed posting stay out of shortlistedToReview.
  setApplication(["needs_you", null, null, 0]);
  const question = holdOnQuestion(store, directId!);
  expect(store.stageCounts()).toMatchObject({
    shortlisted: 3,
    shortlistedToReview: 2,
  });
  // With its question gone and nothing else open, it waits on nobody and
  // nothing carries it forward: the job is back with the ones to review.
  store.sql("UPDATE needs_you SET resolved_at = 2 WHERE id = ?").run(question);
  expect(store.stageCounts().shortlistedToReview).toBeUndefined();
  for (const update of [
    ["ready", null, null, 0],
    ["uncertain", null, null, 0],
    ["failed", null, AI_ACCESS_MESSAGES.authentication, 0],
    ["stopped", null, null, 1],
  ] as const) {
    setApplication(update);
    expect(store.stageCounts()).toMatchObject({
      shortlisted: 3,
      shortlistedToReview: 2,
    });
  }

  // A blocked attempt with no step left in Needs you has ended: nothing
  // carries it forward, so the job is back with the ones to review.
  setApplication(["failed", "blocked", "Security check", 0]);
  expect(store.stageCounts()).toEqual({
    found: 0,
    hidden: 0,
    shortlisted: 3,
    resume: 0,
    applied: 0,
  });

  // Pending automatic receipt check on directId is also excluded.
  store
    .sql(
      `UPDATE applications SET state = 'uncertain', disposition = NULL, error = NULL, posting_closed = 0, attempt = 1
       WHERE job_id = ?`,
    )
    .run(directId!);
  const appId = (
    store
      .sql("SELECT id FROM applications WHERE job_id = ?")
      .get(directId!) as { id: number }
  ).id;
  store
    .sql(
      `INSERT INTO application_receipt_checks (application_id, attempt, interruption)
       VALUES (?, 1, NULL)`,
    )
    .run(appId);
  expect(store.stageCounts()).toMatchObject({
    shortlisted: 3,
    shortlistedToReview: 2,
  });

  // An application waiting on the person in Needs you is with Apply, whatever
  // its resume. Once nothing else holds it, an unapproved Aggressive resume
  // is the person's to review again.
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
       VALUES (?, 'autonomous_submit', 'needs_you', ?, ?)`,
    )
    .run(aggressiveId!, now, now);
  holdOnQuestion(store, aggressiveId!);
  expect(store.stageCounts()).toMatchObject({
    shortlisted: 3,
    shortlistedToReview: 1,
  });
  store
    .sql("UPDATE applications SET state = 'queued' WHERE job_id = ?")
    .run(aggressiveId!);
  expect(store.stageCounts()).toMatchObject({
    shortlisted: 3,
    shortlistedToReview: 2,
  });

  // Stopping or failing (ordinary error) puts directId back in review.
  for (const state of ["stopped", "failed"] as const) {
    store
      .sql(
        `UPDATE applications SET state = ?, disposition = NULL, error = 'Timed out', posting_closed = 0
         WHERE job_id = ?`,
      )
      .run(state, directId!);
    const counts = store.stageCounts();
    expect(counts.shortlisted).toBe(3);
    expect(counts.shortlistedToReview).toBeUndefined();
  }

  // When every shortlisted job is handled by Apply, shortlistedToReview drops to 0
  // while the stage count stays accurate for the Shortlisted tab list.
  store.moveJobs({
    selection: { ids: [reviewId!, aggressiveId!] },
    to: "found",
  });
  store
    .sql(
      `UPDATE applications SET state = 'needs_you', error = NULL WHERE job_id = ?`,
    )
    .run(directId!);
  holdOnQuestion(store, directId!);
  expect(store.stageCounts()).toEqual({
    found: 2,
    hidden: 0,
    shortlisted: 1,
    shortlistedToReview: 0,
    resume: 0,
    applied: 0,
  });
});

it("matches exact punctuated titles, standalone punctuation, and >8-word titles with query/action/palette parity", () => {
  const store = open();
  const exactTitle = "Web Engineer - JS/TS/Flutter";
  const longTitle =
    "Senior Principal Full Stack Web Engineer - JS / TS / Flutter / React (Remote, EU)";
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [
      found(1, { title: exactTitle, company: "Kite Labs", location: "Remote" }),
      found(2, {
        title: "Web Engineer JS TS Flutter",
        company: "Kite Labs",
        location: "Remote",
      }),
      found(3, {
        title: "Web Engineer (JS/TS/Flutter)",
        company: "Kite Labs",
        location: "Remote",
      }),
      found(4, {
        title: "Web Engineer - JS / TS / Flutter",
        company: "Kite Labs",
        location: "Remote",
      }),
      found(5, {
        title: "C++ Systems Engineer",
        company: "KernelWorks",
        location: "Berlin",
      }),
      found(6, {
        title: "C# / .NET Developer",
        company: "DotNetCo",
        location: "Remote",
      }),
      found(7, {
        title: "Cloud Network Engineer",
        company: "CloudCo",
        location: "Remote",
      }),
      found(8, {
        title: 'Build 100% 50%_time build\\tools "local" Role',
        company: "WildcardCo",
        location: "Remote",
      }),
      found(9, {
        title: "Build 1000 500Xtime buildtools local Role",
        company: "WildcardCo",
        location: "Remote",
      }),
      found(10, {
        title: longTitle,
        company: "LongRoleCo",
        location: "Remote",
      }),
      found(11, {
        title: "Café Platform Engineer",
        company: "Zürich Labs",
        location: "Remote",
      }),
    ],
  });
  const [
    exactId,
    noPunctId,
    parensId,
    spacedSlashId,
    cppId,
    csharpId,
    cloudNetId,
    wildcardId,
    plainWildcardId,
    longId,
    cafeId,
  ] = added as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  store.setStage(added, "shortlisted");

  // Pure punctuation tokens never emit empty FTS5 phrases like `"-"*`.
  expect(toTextMatch("-")).toBeNull();
  expect(toTextMatch("C++")).toBeNull();
  expect(toTextMatch(exactTitle)).toBe('"Web"* "Engineer"* "TS"* "Flutter"*');

  const expectShortlistedIds = (text: string, expected: number[]) => {
    const filter = JobFilterSchema.parse({ stage: "shortlisted", text });
    const page = store.listJobs(filter);
    expect(
      page.rows.map((row) => row.id),
      `listJobs(${text})`,
    ).toEqual(expected);
    expect(page.total, `listJobs.total(${text})`).toBe(expected.length);
    expect(store.countJobs(filter), `countJobs(${text})`).toBe(expected.length);
    expect(
      store.searchPalette(text, 20).map((row) => row.id),
      `searchPalette(${text})`,
    ).toEqual(expected);
  };

  expectShortlistedIds(exactTitle, [exactId]);
  expectShortlistedIds("web engineer - js/ts/flutter", [exactId]);
  expectShortlistedIds("JS/TS/Flutter", [parensId, exactId]);
  expectShortlistedIds("-", [longId, spacedSlashId, exactId]);
  expectShortlistedIds("C++", [cppId]);
  expectShortlistedIds("C#", [csharpId]);
  expectShortlistedIds(".NET", [csharpId]);
  expectShortlistedIds("100%", [wildcardId]);
  expectShortlistedIds("50%_time", [wildcardId]);
  expectShortlistedIds("build\\tools", [wildcardId]);
  expectShortlistedIds('"local"', [wildcardId]);
  expectShortlistedIds('"', [wildcardId]);
  expectShortlistedIds(longTitle, [longId]);
  // Pure word diacritic folding stays intact.
  expectShortlistedIds("Cafe", [cafeId]);
  expectShortlistedIds("Zurich", [cafeId]);
  // Confirm non-matching control rows are never pulled into C++ or .NET.
  expect(
    store.listJobs({ stage: "shortlisted", text: "C++" }).rows.map((r) => r.id),
  ).not.toContain(cloudNetId);
  expect(
    store
      .listJobs({ stage: "shortlisted", text: ".NET" })
      .rows.map((r) => r.id),
  ).not.toContain(cloudNetId);
  expect(
    store
      .listJobs({ stage: "shortlisted", text: exactTitle })
      .rows.map((r) => r.id),
  ).not.toContain(noPunctId);
  expect(
    store
      .listJobs({ stage: "shortlisted", text: "100%" })
      .rows.map((r) => r.id),
  ).not.toContain(plainWildcardId);

  // Filter-wide actions (resumes counts, Apply selection, and moveJobs) share the exact predicate.
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  const now = Date.now();
  for (const id of [exactId, noPunctId, parensId, spacedSlashId]) {
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at)
         VALUES (?, 'original', 'ready', ?)`,
      )
      .run(id, now);
  }
  const exactFilter = JobFilterSchema.parse({
    stage: "shortlisted",
    text: exactTitle,
  });
  expect(resumes.countReady(exactFilter)).toBe(1);
  expect(resumes.countReady(exactFilter, true)).toBe(1);
  expect(resumes.listBulkApplyReadyCompanies(exactFilter)).toEqual([
    { id: exactId, company: "Kite Labs" },
  ]);
  expect(
    applications.selectedJobIds({ filter: exactFilter, except: [] }),
  ).toEqual([exactId]);
  const move = store.moveJobs({
    selection: { filter: exactFilter, except: [] },
    to: "found",
  });
  expect(move.moved).toBe(1);
  expect(store.getJob(exactId)?.stage).toBe("found");
  expect(store.getJob(noPunctId)?.stage).toBe("shortlisted");
  expect(store.getJob(parensId)?.stage).toBe("shortlisted");
  expect(store.getJob(spacedSlashId)?.stage).toBe("shortlisted");
  store.undoMove(move.moveId!);
  expect(store.getJob(exactId)?.stage).toBe("shortlisted");

  // Palette >256 FTS hits with literal punctuation narrowing stays exact.
  const bulkJobs = Array.from({ length: 270 }, (_, idx) =>
    found(100 + idx, {
      title: `Network Platform Engineer ${idx + 1}`,
      company: "NetCorp",
      location: "Remote",
    }),
  );
  store.saveFoundJobs({ searchId: null, jobs: bulkJobs });
  expect(store.searchPalette(".NET", 8).map((row) => row.id)).toEqual([
    csharpId,
  ]);
  expect(store.searchPalette("C++", 8).map((row) => row.id)).toEqual([cppId]);
  expect(store.searchPalette(exactTitle, 8).map((row) => row.id)).toEqual([
    exactId,
  ]);
});

it("exposes hideOwner on hidden ineligible jobs in listJobs/getJob and clears it cleanly on manual unhide", () => {
  const store = open();
  const [blockedId, openId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      found(1, {
        title: "US-Only React Engineer",
        company: "Atlas",
        location: "Remote, US",
      }),
      found(2, {
        title: "EU React Engineer",
        company: "Nordic",
        location: "Remote, EU",
      }),
    ],
  }).added as [number, number];

  store.setFit([
    {
      id: blockedId,
      score: 18,
      summary: "Strong React fit, US-only authorization.",
      reasons: ["React"],
      gaps: ["US work authorization"],
      eligibility: {
        assessment: "blocked",
        explanation: "US residency and work authorization required.",
        quote: "Must reside in the US",
        kind: "country_remote",
        countries: ["US"],
      },
    },
    {
      id: openId,
      score: 85,
      summary: "Strong EU match.",
      reasons: ["React"],
      gaps: [],
      eligibility: {
        assessment: "compatible",
        explanation: "Remote across Europe.",
        quote: "Remote EU",
        kind: "broader_remote",
        countries: ["EU"],
      },
    },
  ]);

  const foundPage = store.listJobs({ stage: "found" });
  expect(foundPage.rows.map((r) => r.id)).toEqual([openId]);
  expect(foundPage.rows[0]?.hideOwner).toBeUndefined();
  expect(foundPage.counts).toMatchObject({ found: 1, hidden: 1 });

  const hiddenPage = store.listJobs({ stage: "hidden" });
  expect(hiddenPage.rows).toHaveLength(1);
  expect(hiddenPage.rows[0]).toMatchObject({
    id: blockedId,
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: US residency and work authorization required.",
  });

  const unhidden = store.moveJobs({
    selection: { ids: [blockedId] },
    to: "found",
  });
  expect(unhidden.moved).toBe(1);
  expect(unhidden.counts).toMatchObject({ found: 2, hidden: 0 });
  expect(store.getJob(blockedId)).toMatchObject({
    stage: "found",
    stageNote: null,
  });
  expect(store.getJob(blockedId)?.hideOwner).toBeUndefined();
});

describe("freshness tie-breaking and www URL deduplication", () => {
  it("ranks a 378-day-old job discovered today below fresher postings at the same fit score across listJobs cursors and daily-run intake", () => {
    const store = open();
    const nowMs = Date.parse("2026-10-25T12:00:00.000Z");
    const dayMs = 86_400_000;
    const stalePostedIso = new Date(nowMs - 378 * dayMs).toISOString();
    const freshPostedIso = new Date(nowMs - 1 * dayMs).toISOString();

    const saved = store.saveFoundJobs({
      searchId: "s-fresh",
      jobs: [
        found(1, {
          title: "Stale Role",
          url: "https://board.example.test/jobs/stale-378",
          sourceJobId: "stale-378",
          postedAt: stalePostedIso,
        }),
        found(2, {
          title: "Fresh Role",
          url: "https://board.example.test/jobs/fresh-1d",
          sourceJobId: "fresh-1d",
          postedAt: freshPostedIso,
        }),
        found(3, {
          title: "Undated Today Role",
          url: "https://board.example.test/jobs/undated-today",
          sourceJobId: "undated-today",
          postedAt: null,
        }),
      ],
    });
    const [staleId, freshId, undatedId] = saved.added as [
      number,
      number,
      number,
    ];

    // Stale job discovered most recently (today), fresh job discovered 2 days ago,
    // undated job discovered 12 hours ago (between fresh postedAt and now).
    store.sql("UPDATE jobs SET found_at = ? WHERE id = ?").run(nowMs, staleId);
    store
      .sql("UPDATE jobs SET found_at = ? WHERE id = ?")
      .run(nowMs - 2 * dayMs, freshId);
    store
      .sql("UPDATE jobs SET found_at = ? WHERE id = ?")
      .run(nowMs - 12 * 3_600_000, undatedId);

    store.setFit([
      { id: staleId, score: 85, summary: "Match", reasons: [], gaps: [] },
      { id: freshId, score: 85, summary: "Match", reasons: [], gaps: [] },
      { id: undatedId, score: 85, summary: "Match", reasons: [], gaps: [] },
    ]);

    // Walk cursor page-by-page (limit 1) to verify fresh_at cursor pagination.
    const pagedIds: number[] = [];
    let cursor: string | null = null;
    do {
      const page = store.listJobs({
        stage: "found",
        sort: "best_fit",
        limit: 1,
        cursor,
      });
      pagedIds.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);

    // Undated (fresh_at = now - 12h) > Fresh dated (fresh_at = now - 24h) > Stale (fresh_at = now - 378d).
    expect(pagedIds).toEqual([undatedId, freshId, staleId]);

    // Daily-run candidate selection uses the same freshness tie-breaker.
    const dailyRun = createDailyRunStore(store);
    const candidates = dailyRun.findEligibleFoundJobCandidatesForCycle({
      minFit: 80,
      postedAfterMs: null,
    });
    expect(candidates.map((row) => row.id)).toEqual([
      undatedId,
      freshId,
      staleId,
    ]);
  });

  it("upgrades legacy jobs_by_fit / jobs_by_search / jobs_by_mode_fit indexes on open without TEMP B-TREE", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-fit-idx-"));
    const dbPath = path.join(dir, "jobs.db");
    let initial: ReturnType<typeof openJobStore> | null = null;
    let reopened: ReturnType<typeof openJobStore> | null = null;
    try {
      initial = openJobStore(dbPath);
      initial.db.exec(`
        DROP INDEX jobs_by_fit;
        DROP INDEX jobs_by_search;
        DROP INDEX jobs_by_mode_fit;
        CREATE INDEX jobs_by_fit ON jobs (stage, fit_score DESC, found_at DESC, id DESC);
        CREATE INDEX jobs_by_search ON jobs (found_by, stage, fit_score DESC, found_at DESC, id DESC);
        CREATE INDEX jobs_by_mode_fit ON jobs (stage, work_modes, fit_score DESC, found_at DESC, id DESC);
      `);
      initial.close();
      initial = null;

      reopened = openJobStore(dbPath);

      const query = JobListQuerySchema.parse({
        stage: "found",
        workModes: ["remote", "hybrid"],
        minFit: 60,
        sort: "best_fit",
      });
      const plan = reopened
        .sql(`EXPLAIN QUERY PLAN ${jobPageSql(query, 0).sql}`)
        .all(...jobPageSql(query, 0).params) as { detail: string }[];
      expect(plan.map((row) => row.detail).join("\n")).not.toContain(
        "TEMP B-TREE",
      );
    } finally {
      initial?.close();
      reopened?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collapses exact www. and non-www. posting URLs into a single job on save and on legacy reopen", () => {
    expect(normalizeUrl("https://www.board.example.test/jobs/378")).toBe(
      normalizeUrl("https://board.example.test/jobs/378"),
    );

    const store = open();
    const stalePostedAt = "2025-10-12T00:00:00.000Z";
    const first = store.saveFoundJobs({
      searchId: "s-www-1",
      jobs: [
        found(1, {
          title: "Principal Engineer",
          url: "https://www.board.example.test/jobs/378",
          sourceJobId: null,
          postedAt: stalePostedAt,
        }),
      ],
    });
    const second = store.saveFoundJobs({
      searchId: "s-www-2",
      jobs: [
        found(2, {
          title: "Principal Engineer",
          url: "https://board.example.test/jobs/378",
          sourceJobId: null,
          postedAt: stalePostedAt,
        }),
      ],
    });

    expect(first.added).toHaveLength(1);
    expect(second.added).toHaveLength(0);
    expect(second.merged).toEqual(first.added);
    expect(store.listJobs({ stage: "found" }).rows).toHaveLength(1);

    // Legacy database with separate www. and non-www. rows collapses them on reopen.
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-www-dedup-"));
    const dbPath = path.join(dir, "jobs.db");
    let legacy: ReturnType<typeof openJobStore> | null = null;
    let reopened: ReturnType<typeof openJobStore> | null = null;
    try {
      legacy = openJobStore(dbPath);
      legacy.db.exec(`
        INSERT INTO jobs (id, stage, stage_at, title, company, location, posted_at, found_at, seen_at, source_label, url)
        VALUES
          (10, 'found', 1000, 'Staff Engineer', 'Acme', 'Remote', 100, 1000, 1000, 'Board', 'https://www.board.example.test/jobs/dup-378'),
          (11, 'found', 2000, 'Staff Engineer', 'Acme', 'Remote', 100, 2000, 2000, 'Board', 'https://board.example.test/jobs/dup-378');
        INSERT INTO job_details (job_id, description) VALUES (10, 'Desc'), (11, 'Desc');
        INSERT INTO job_keys (key, job_id) VALUES
          ('url:www.board.example.test/jobs/dup-378', 10),
          ('url:board.example.test/jobs/dup-378', 11);
      `);
      legacy.close();
      legacy = null;

      reopened = openJobStore(dbPath);
      // Desktop startup runs the merge after schema and key migration.
      expect(reopened.mergeSamePostings().merged).toHaveLength(1);
      expect(reopened.listJobs({ stage: "found" }).rows).toHaveLength(1);
    } finally {
      legacy?.close();
      reopened?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
