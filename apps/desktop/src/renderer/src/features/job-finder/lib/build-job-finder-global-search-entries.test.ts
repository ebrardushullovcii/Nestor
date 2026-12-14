// @vitest-environment jsdom

import type { FoundJob, JobListQueryInput } from "@nestor/contracts";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { searchSavedJobs } from "./build-job-finder-global-search-entries";

let store: JobStore;

function job(n: number, title: string, company: string): FoundJob {
  return {
    title,
    company,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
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
    description: `Listing ${n}`,
  };
}

beforeEach(() => {
  store = openJobStore(":memory:");
  const run = (name: string, input: JobListQueryInput) => {
    if (name === "list_jobs") return Promise.resolve(store.listJobs(input));
    return Promise.reject(new Error(`${name} is not stubbed`));
  };
  Object.assign(window, { nestor: { jobs: { run } } });
});

afterEach(() => store.close());

describe("searchSavedJobs", () => {
  it("finds saved jobs in every stage and opens each on the screen that lists it", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        job(1, "Supply Chain Analyst", "Spool"),
        job(2, "Supply Planner", "Crate"),
        job(3, "Data Analyst", "Ledger"),
        job(4, "Analyst, Logistics", "Freight"),
        job(5, "Frontend Engineer", "Pixel"),
      ],
    });
    store.setStage([added[1]!], "shortlisted");
    store.setStage([added[2]!], "applied");
    store.setStage([added[3]!], "hidden");

    const { entries, incomplete } = await searchSavedJobs("analyst");
    expect(incomplete).toBe(false);

    expect(
      entries.map((entry) => [entry.title, entry.kind, entry.href]),
    ).toEqual([
      ["Supply Chain Analyst", "job", `/job-finder/discovery?job=${added[0]}`],
      [
        "Data Analyst",
        "application",
        `/job-finder/applications?jobId=${added[2]}`,
      ],
      ["Analyst, Logistics", "job", `/job-finder/discovery?job=${added[3]}`],
    ]);
    expect(entries[0]?.subtitle).toBe("Spool · Remote · Found");
    expect(entries[2]?.subtitle).toBe("Freight · Remote · Hidden");

    const [shortlisted] = (await searchSavedJobs("crate")).entries;
    expect(shortlisted?.href).toBe(
      `/job-finder/review-queue?jobId=${added[1]}`,
    );
    expect((await searchSavedJobs("nothing here")).entries).toEqual([]);
  });

  it("says when a stage held back further matches", async () => {
    store.saveFoundJobs({
      searchId: null,
      jobs: [
        job(1, "Data Analyst", "Ledger"),
        job(2, "Supply Analyst", "Spool"),
        job(3, "Risk Analyst", "Crate"),
      ],
    });
    const capped = await searchSavedJobs("analyst", 2);
    expect(capped.entries).toHaveLength(2);
    expect(capped.limited).toBe(true);
    expect((await searchSavedJobs("analyst", 8)).limited).toBe(false);
  });

  it("finds nothing for a query without a word", async () => {
    store.saveFoundJobs({ searchId: null, jobs: [job(1, "Analyst", "Spool")] });
    for (const query of ['""', '"', "  "])
      expect(await searchSavedJobs(query)).toEqual({
        entries: [],
        incomplete: false,
        failed: false,
        limited: false,
      });
  });

  it("finds exact punctuated titles and pure-punctuation tokens without false positives", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        job(1, "Web Engineer - JS/TS/Flutter", "Kite Labs"),
        job(2, "Web Engineer JS TS Flutter", "Kite Labs"),
        job(3, "C++ Systems Engineer", "KernelWorks"),
        job(4, "Cloud Network Engineer", "CloudCo"),
        job(5, "Platform -- Core Engineer", "DashCo"),
      ],
    });
    store.setStage([added[0]!], "shortlisted");

    expect(
      (await searchSavedJobs("Web Engineer - JS/TS/Flutter")).entries.map(
        (entry) => entry.title,
      ),
    ).toEqual(["Web Engineer - JS/TS/Flutter"]);
    expect(
      (await searchSavedJobs("C++")).entries.map((entry) => entry.title),
    ).toEqual(["C++ Systems Engineer"]);
    expect(
      (await searchSavedJobs("--")).entries.map((entry) => entry.title),
    ).toEqual(["Platform -- Core Engineer"]);
  });

  it("keeps the stages it could read when one fails", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1, "Data Analyst", "Ledger"), job(2, "Analyst", "Spool")],
    });
    store.setStage([added[1]!], "shortlisted");
    Object.assign(window.nestor.jobs, {
      run: (_name: string, input: JobListQueryInput) =>
        input.stage === "shortlisted"
          ? Promise.reject(new Error("database is locked"))
          : Promise.resolve(store.listJobs(input)),
    });

    const { entries, incomplete } = await searchSavedJobs("analyst");

    expect(incomplete).toBe(true);
    expect((await searchSavedJobs("analyst")).failed).toBe(false);
    expect(entries.map((entry) => entry.title)).toEqual(["Data Analyst"]);
  });

  it("says the search failed when no stage can be read", async () => {
    Object.assign(window.nestor.jobs, {
      run: () => Promise.reject(new Error("database is locked")),
    });
    expect(await searchSavedJobs("analyst")).toEqual({
      entries: [],
      incomplete: true,
      failed: true,
      limited: false,
    });
  });

  it("uses the single-IPC searchPalette fast path when available and preserves active application labels", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        job(1, "Supply Chain Analyst", "Spool"),
        job(2, "Supply Planner", "Crate"),
        job(3, "Resume Analyst", "Canvas"),
        job(4, "Data Analyst", "Ledger"),
        job(5, "Analyst, Logistics", "Freight"),
      ],
    });
    store.setStage([added[1]!], "shortlisted");
    store.setStage([added[2]!], "resume");
    store.setStage([added[3]!], "applied");
    store.setStage([added[4]!], "hidden");

    let paletteCalls = 0;
    let listCalls = 0;
    Object.assign(window.nestor.jobs, {
      run: () => {
        listCalls += 1;
        return Promise.reject(new Error("should not fall back to list_jobs"));
      },
      searchPalette: (input: { text: string; perStage?: number }) => {
        paletteCalls += 1;
        return Promise.resolve(
          store
            .searchPalette(input.text, input.perStage)
            .map((row) =>
              row.id === added[2]
                ? { ...row, applicationState: "needs_you" as const }
                : row,
            ),
        );
      },
    });

    const result = await searchSavedJobs("analyst");
    expect(paletteCalls).toBe(1);
    expect(listCalls).toBe(0);
    expect(result.incomplete).toBe(false);
    expect(result.failed).toBe(false);
    expect(
      result.entries.map((entry) => [
        entry.title,
        entry.kind,
        entry.href,
        entry.subtitle,
      ]),
    ).toEqual([
      [
        "Supply Chain Analyst",
        "job",
        `/job-finder/discovery?job=${added[0]}`,
        "Spool · Remote · Found",
      ],
      [
        "Resume Analyst",
        "job",
        `/job-finder/review-queue?jobId=${added[2]}`,
        "Canvas · Remote · Needs you",
      ],
      [
        "Data Analyst",
        "application",
        `/job-finder/applications?jobId=${added[3]}`,
        "Ledger · Remote · Applied",
      ],
      [
        "Analyst, Logistics",
        "job",
        `/job-finder/discovery?job=${added[4]}`,
        "Freight · Remote · Hidden",
      ],
    ]);
  });
});
