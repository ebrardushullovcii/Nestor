import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { createApplicationStore } from "../applications/application-store";

import { approveOriginalResumesForTests } from "../job-store";
import { listingPath, postingNumber } from "./posting-numbers";
import type { JobStore } from "../shared/store";
import { normalizeUrl } from "./urls";
import { openJobStore } from "../open-job-store";

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function listing(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Senior Product Engineer with AI (remote)",
    company: "Capmo",
    location: "Remote (Everywhere)",
    workModes: ["remote"],
    url: "https://wellfound.com/jobs/4420223-senior-product-engineer-with-ai-remote",
    applyUrl: null,
    sourceId: "2",
    sourceLabel: "wellfound.com/jobs",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build construction software end to end with AI tools.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

// The three addresses one Capmo Wellfound posting had as it was retitled.
const eventDriven = listing({
  title: "Senior Fullstack Engineer (3 days in the office)",
  location: "Berlin, Germany; Munich, Germany; Remote (Everywhere)",
  workModes: ["remote", "hybrid"],
  url: "https://wellfound.com/jobs/4420223-senior-fullstack-engineer-event-driven-systems-3-days-in-the-office",
});
const officeSlug = listing({
  url: "https://wellfound.com/jobs/4420223-senior-fullstack-engineer-3-days-in-the-office",
});
const current = listing({ sourceJobId: "4420223" });

function save(store: JobStore, job: FoundJob) {
  return store.saveFoundJobs({ searchId: null, jobs: [job] });
}

/** Moves a saved job to another address, as rows saved before this fix were. */
function relist(store: JobStore, id: number, url: string) {
  const old = store.sql("SELECT url FROM jobs WHERE id = ?").get(id) as {
    url: string;
  };
  store.sql("UPDATE jobs SET url = ? WHERE id = ?").run(url, id);
  store
    .sql("UPDATE job_sightings SET url = ? WHERE job_id = ? AND url = ?")
    .run(url, id, old.url);
  store
    .sql("UPDATE job_keys SET key = ? WHERE job_id = ? AND key = ?")
    .run(`url:${normalizeUrl(url)}`, id, `url:${normalizeUrl(old.url)}`);
}

/** The person applied to this job and the application was sent. */
function sent(store: JobStore, id: number) {
  approveOriginalResumesForTests(store, [id]);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [id] } });
  const application = applications.forJobs([id])[0]!;
  store
    .sql(
      "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE id = ?",
    )
    .run(Date.now(), application.id);
  store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(id);
  return application.id;
}

describe("postingNumber and listingPath", () => {
  it("reads a board path and the words of its last segment", () => {
    expect(listingPath(normalizeUrl(eventDriven.url))?.parent).toBe(
      "wellfound.com/jobs",
    );
    expect(
      listingPath(
        normalizeUrl(
          "https://remotive.com/remote-jobs/software-development/senior-back-end-developerusa-2091135",
        ),
      ),
    ).toMatchObject({
      parent: "remotive.com/remote-jobs/software-development",
      tokens: new Set(["senior", "back", "end", "developerusa", "2091135"]),
    });
    expect(listingPath("acme.test/4420223-engineer")).toBeNull();
  });

  it("takes only distinctive numbers", () => {
    expect(postingNumber("4420223")).toBe("4420223");
    expect(postingNumber("JR12345")).toBe("jr12345");
    expect(postingNumber("2026")).toBeNull();
    expect(postingNumber("engineer")).toBeNull();
    expect(postingNumber("https://wellfound.com/jobs/4420223-x")).toBeNull();
  });
});

describe("one board posting under several retitled addresses", () => {
  it("joins a newly read address that reports the number to the earlier saved ones", () => {
    const store = open();
    const [first] = save(store, eventDriven).added;
    const [second] = save(store, officeSlug).added;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    // Neither earlier read reported the number, and no rule ties two
    // addresses on one board.
    expect(second).not.toBe(first);

    const result = save(store, current);
    expect(result.added).toEqual([]);
    expect(result.ids).toHaveLength(1);
    // With no record of its own in either, the two earlier jobs join too.
    const kept = result.ids[0]!;
    expect([first, second]).toContain(kept);
    const job = store.getJob(kept)!;
    expect(job.sightings.map((s) => s.url).sort()).toEqual(
      [eventDriven.url, officeSlug.url, current.url].sort(),
    );
    expect(store.stageCounts().found).toBe(1);
    // The next startup keeps every address of the posting on the job.
    expect(store.mergeSamePostings()).toEqual({
      untangled: [],
      merged: [],
      keptApart: [],
    });
    expect(store.getJob(kept)?.sightings).toHaveLength(3);
  });

  it("finds the sent job when a later address does not report the number", () => {
    const store = open();
    const [applied] = save(store, current).added;
    sent(store, applied!);
    const result = save(store, officeSlug);
    expect(result.added).toEqual([]);
    expect(result.ids).toEqual([applied]);
    const job = store.getJob(applied!)!;
    // The sent job keeps the role it was applied to.
    expect(job.title).toBe(current.title);
    expect(job.stage).toBe("applied");
    expect(job.sightings).toHaveLength(2);
    expect(store.mergeSamePostings().untangled).toEqual([]);
    expect(store.getJob(applied!)?.sightings).toHaveLength(2);
    // A third address of it, again without the number, joins too.
    expect(save(store, eventDriven).ids).toEqual([applied]);
  });

  it("still lets go of an unrelated listing joined to a job by mistake", () => {
    const store = open();
    const [id] = save(store, current).added;
    store
      .sql(
        `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
         VALUES (?, ?, 'wellfound.com/jobs', '2', 'wellfound.com/jobs', NULL, 1)`,
      )
      .run(id!, "https://wellfound.com/jobs/5133312-senior-frontend-engineer");
    expect(store.mergeSamePostings().untangled).toEqual([{ id, released: 1 }]);
  });

  it("ties a number at the end of the address too (Remotive)", () => {
    const store = open();
    const remotive = (slug: string, sourceJobId: string | null) =>
      listing({
        title: "Senior Back-end Developer",
        company: "Lemon.io",
        url: `https://remotive.com/remote-jobs/software-development/${slug}`,
        sourceId: "6",
        sourceJobId,
      });
    const [first] = save(
      store,
      remotive("senior-back-end-developer-2091135", null),
    ).added;
    const result = save(
      store,
      remotive("senior-back-end-developerusa-2091135", "2091135"),
    );
    expect(result.added).toEqual([]);
    expect(result.ids).toEqual([first]);
  });

  it("keeps different numbers on one board apart even with one title", () => {
    const store = open();
    const a = save(store, current);
    const b = save(
      store,
      listing({
        url: "https://wellfound.com/jobs/4420224-senior-product-engineer-with-ai-remote",
        sourceJobId: "4420224",
      }),
    );
    expect(a.added).toHaveLength(1);
    expect(b.added).toHaveLength(1);
    const related = store.getJob(a.added[0]!)?.relatedPostings ?? [];
    expect(related.map((posting) => posting.id)).toEqual(b.added);
    expect(related[0]?.sharedPostingNumber).toBeUndefined();
  });

  it("does not tie the same number on another board, or another employer's listing", () => {
    const store = open();
    save(store, current);
    const otherBoard = save(
      store,
      listing({
        title: "Platform Engineer",
        url: "https://otherboard.test/jobs/4420223-platform-engineer",
        sourceId: "9",
      }),
    );
    expect(otherBoard.added).toHaveLength(1);
    const otherEmployer = save(
      store,
      listing({
        title: "Data Engineer",
        company: "Bloom",
        url: "https://wellfound.com/jobs/4420223-data-engineer",
      }),
    );
    expect(otherEmployer.added).toHaveLength(1);
  });

  it("never treats a shared deadline in the address as a posting number", () => {
    const store = open();
    const recruitee = (title: string, slug: string, sourceJobId: string) =>
      listing({
        title,
        company: "AlmavivA de Belgique",
        url: `https://almavivadebelgique.recruitee.com/o/${slug}`,
        sourceId: "r",
        sourceJobId,
      });
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: [
        recruitee(
          "Full Stack Developer Java/Angular",
          "full-stack-developer-javaangular-remote-from-eu-deadline-301126",
          "6721520",
        ),
        recruitee(
          "Backend Developer Python",
          "backend-developer-python-remote-from-eu-deadline-301126",
          "6721214",
        ),
      ],
    });
    expect(saved.added).toHaveLength(2);
    // Even when a reader reported the shared token as a number once.
    const third = save(
      store,
      recruitee(
        "AI/ML Engineer",
        "aiml-engineer-remote-from-eu-deadline-301126",
        "301126",
      ),
    );
    expect(third.added).toHaveLength(1);
    expect(store.mergeSamePostings().merged).toEqual([]);
  });

  it("keeps a job whose own source ID names another posting apart", () => {
    const store = open();
    const sentJob = save(store, current).added[0]!;
    sent(store, sentJob);
    const other = save(
      store,
      listing({
        url: "https://wellfound.com/jobs/4420223-senior-product-engineer",
        sourceJobId: "9999999",
      }),
    );
    expect(other.added).toHaveLength(1);
    const otherId = other.added[0]!;
    for (const id of [sentJob, otherId]) {
      const related = store.getJob(id)?.relatedPostings ?? [];
      expect(related.some((row) => row.sharedPostingNumber)).toBe(false);
    }
    expect(store.mergeSamePostings().merged).toEqual([]);
  });
});

describe("rows saved before the fix", () => {
  /** Saves the live Capmo set apart, as the Windows ledger review found it. */
  function legacyCapmo(store: JobStore) {
    const ids = [eventDriven, officeSlug, current].map(
      (job, index) =>
        save(
          store,
          listing({
            ...job,
            url: `https://placeholder.test/jobs/legacy-${index}`,
          }),
        ).added[0]!,
    );
    ids.forEach((id, index) =>
      relist(store, id, [eventDriven, officeSlug, current][index]!.url),
    );
    return ids as [number, number, number];
  }

  it("keeps jobs that each have a resume apart and shows Apply the sent one", () => {
    const store = open();
    const [first, second, applied] = legacyCapmo(store);
    const applicationId = sent(store, applied);
    approveOriginalResumesForTests(store, [first, second]);
    store.setStage([first, second], "shortlisted");

    const report = store.mergeSamePostings();
    expect(report.merged).toEqual([]);
    expect(report.keptApart).toEqual(
      expect.arrayContaining([
        { ids: [first, applied], tables: ["resumes"] },
        { ids: [second, applied], tables: ["resumes"] },
      ]),
    );
    for (const id of [first, second]) {
      const job = store.getJob(id)!;
      expect(job.stage).toBe("shortlisted");
      expect(job.relatedPostings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: applied,
            stage: "applied",
            sharedPostingNumber: "4420223",
          }),
        ]),
      );
    }
    // The sent application is unchanged.
    expect(createApplicationStore(store).forJobs([applied])[0]).toMatchObject({
      id: applicationId,
      state: "submitted",
    });
    expect(store.getJob(applied)?.relatedPostings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first, sharedPostingNumber: "4420223" }),
        expect.objectContaining({ id: second, sharedPostingNumber: "4420223" }),
      ]),
    );
  });

  it("joins shortlisted copies with no record of their own into the sent job", () => {
    const store = open();
    const [first, second, applied] = legacyCapmo(store);
    const applicationId = sent(store, applied);
    store.setStage([first, second], "shortlisted");

    const report = store.mergeSamePostings();
    expect(report.keptApart).toEqual([]);
    expect(report.merged).toEqual(
      expect.arrayContaining([
        { kept: applied, merged: first },
        { kept: applied, merged: second },
      ]),
    );
    expect(store.getJob(first)).toBeNull();
    expect(store.getJob(second)).toBeNull();
    const job = store.getJob(applied)!;
    expect(job.stage).toBe("applied");
    expect(job.sightings).toHaveLength(3);
    expect(createApplicationStore(store).forJobs([applied])[0]?.id).toBe(
      applicationId,
    );
    expect(store.stageCounts()).toMatchObject({ shortlisted: 0 });
    expect(store.mergeSamePostings()).toEqual({
      untangled: [],
      merged: [],
      keptApart: [],
    });
  });
});
