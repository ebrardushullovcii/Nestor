import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";

import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";

const stores: JobStore[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function open(path = ":memory:"): JobStore {
  const store = openJobStore(path);
  stores.push(store);
  return store;
}

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "nestor-req-collisions-"));
  dirs.push(dir);
  return join(dir, "jobs.db");
}

function makeJob(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Software Engineer",
    company: "Acme",
    location: "Remote",
    workModes: ["remote"],
    url: "https://acme.example/careers/jobs/12345",
    applyUrl: null,
    sourceId: "direct",
    sourceLabel: "careers",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Synthetic posting.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

type Mode = "save" | "restart";

/**
 * Saves each batch, then either checks the live store ("save") or closes it,
 * reopens the file and runs the startup merge ("restart"), which regroups
 * every saved requisition key.
 */
function run(mode: Mode, batches: FoundJob[][]): JobStore {
  if (mode === "save") {
    const store = open();
    for (const jobs of batches) store.saveFoundJobs({ searchId: "s1", jobs });
    return store;
  }
  const path = tempDbPath();
  const first = openJobStore(path);
  // Save each batch separately: the startup merge must not join what the
  // live save kept apart.
  for (const jobs of batches) first.saveFoundJobs({ searchId: "s1", jobs });
  first.close();
  const reopened = open(path);
  reopened.mergeSamePostings();
  return reopened;
}

/** Each saved job's sighting URLs, sorted, so tests can name the groups. */
function groups(store: JobStore): string[][] {
  return store
    .listJobs({ stage: "found" })
    .rows.map((row) =>
      store
        .getJob(row.id)!
        .sightings.map((s) => s.url)
        .sort(),
    )
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
}

describe.each(["save", "restart"] as const)(
  "requisition IDs are not identity across employers (%s)",
  (mode) => {
    it("keeps the board's own number under /careers/ separate from the employer's number", () => {
      const direct = makeJob({ title: "Data Engineer" });
      const board = makeJob({
        title: "Office Manager",
        sourceId: "jobboard",
        url: "https://board.example/careers/acme/12345",
      });
      const store = run(mode, [[board], [direct]]);
      expect(groups(store)).toEqual([[direct.url], [board.url]]);
    });

    it("keeps a local number on a card without a company apart from another employer's same number", () => {
      const acme = makeJob({
        title: "Backend Engineer",
        company: "Acme",
        url: "https://acme.example/careers/jobs/12345",
        sourceId: "acme-direct",
      });
      const card = makeJob({
        title: "Sales Manager",
        company: "Company not stated",
        location: "Berlin",
        url: "https://board.example/listing/sales-manager-77",
        applyUrl: "https://globex.example/careers/jobs/12345",
        sourceId: "board",
        sourceLabel: "board.example",
      });
      const store = run(mode, [[acme], [card]]);
      expect(groups(store)).toEqual(
        [[card.url], [acme.url]].sort((a, b) => a[0]!.localeCompare(b[0]!)),
      );
    });

    it("keeps two employer-less cards whose forms share a local number on different employer sites apart", () => {
      const alpha = makeJob({
        title: "Data Analyst",
        company: "",
        url: "https://board.example/listing/data-analyst-1",
        applyUrl: "https://alpha.example/careers/jobs/12345",
        sourceId: "board",
      });
      const beta = makeJob({
        title: "Data Analyst",
        company: "",
        url: "https://otherboard.example/listing/data-analyst-2",
        applyUrl: "https://beta.example/careers/jobs/12345",
        sourceId: "otherboard",
      });
      const store = run(mode, [[alpha], [beta]]);
      expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
    });

    it("keeps a Workday-style local requisition code apart across prefix-similar employers", () => {
      const meta = makeJob({
        title: "Platform Engineer",
        company: "Meta",
        url: "https://meta.wd1.myworkdayjobs.com/en-US/External/job/Remote/Platform-Engineer_R12345",
        sourceId: "meta-wd",
        facts: { fullListingRead: true, atsProvider: "workday" },
      });
      const metaFinancial = makeJob({
        title: "Branch Teller",
        company: "Meta Financial Group",
        location: "Sioux Falls, SD",
        url: "https://metafinancial.wd5.myworkdayjobs.com/en-US/careers/job/Sioux-Falls/Branch-Teller_R12345",
        sourceId: "mf-wd",
        facts: { fullListingRead: true, atsProvider: "workday" },
      });
      const store = run(mode, [[meta], [metaFinancial]]);
      expect(store.listJobs({ stage: "found" }).rows).toHaveLength(2);
    });

    it("keeps distinct employer postings apart when they share one numbered intake form", () => {
      const berlin = makeJob({
        title: "Software Engineer",
        company: "Acme",
        location: "Berlin",
        url: "https://acme.example/careers/11111111-1111-4111-8111-111111111111",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/4000001",
        sourceId: "acme-direct",
      });
      const london = makeJob({
        title: "Software Engineer",
        company: "Acme",
        location: "London",
        url: "https://acme.example/careers/22222222-2222-4222-8222-222222222222",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/4000001",
        sourceId: "acme-direct",
      });
      const store = run(mode, [[berlin], [london]]);
      expect(groups(store)).toEqual([[berlin.url], [london.url]]);
    });

    it("still joins the employer careers page with its ATS posting for an ID it shares with no other posting", () => {
      const direct = makeJob({
        title: "Site Reliability Engineer",
        company: "Acme",
        url: "https://acme.example/careers/site-reliability-engineer-4000777",
        sourceId: "acme-direct",
      });
      const ats = makeJob({
        title: "Site Reliability Engineer",
        company: "Acme Inc.",
        url: "https://boards.greenhouse.io/acme/jobs/4000777",
        sourceId: "acme-gh",
        sourceJobId: "4000777",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });
      const store = run(mode, [[direct], [ats]]);
      expect(groups(store)).toEqual([[ats.url, direct.url].sort()]);
    });

    it.each([false, true])(
      "joins a careers page with its own number to the ATS posting it applies on (ats first=%s)",
      (atsFirst) => {
        const direct = makeJob({
          title: "Site Reliability Engineer",
          company: "Acme",
          url: "https://acme.example/careers/jobs/55555",
          applyUrl: "https://boards.greenhouse.io/acme/jobs/4000777",
          sourceId: "acme-direct",
        });
        const ats = makeJob({
          title: "Site Reliability Engineer",
          company: "Acme",
          url: "https://boards.greenhouse.io/acme/jobs/4000777",
          sourceId: "acme-gh",
          sourceJobId: "4000777",
          facts: { fullListingRead: true, atsProvider: "greenhouse" },
        });
        const store = run(
          mode,
          atsFirst ? [[ats], [direct]] : [[direct], [ats]],
        );
        expect(groups(store)).toEqual([[ats.url, direct.url].sort()]);
      },
    );

    it("joins a card without a company to the posting through its global UUID", () => {
      const uuid = "33333333-3333-4333-8333-333333333333";
      const direct = makeJob({
        title: "Product Designer",
        company: "Linear",
        url: `https://linear.app/careers/${uuid}`,
        sourceId: "linear-direct",
      });
      const card = makeJob({
        title: "Product Designer",
        company: "Company not stated",
        url: "https://board.example/listing/product-designer-9",
        applyUrl: `https://jobs.ashbyhq.com/linear/${uuid}/application`,
        sourceId: "board",
      });
      const store = run(mode, [[direct], [card]]);
      expect(groups(store)).toEqual([[card.url, direct.url].sort()]);
    });

    it("joins a card without a company to the exact ATS form it links to", () => {
      const ats = makeJob({
        title: "Site Reliability Engineer",
        company: "Acme",
        url: "https://boards.greenhouse.io/acme/jobs/4000777",
        sourceId: "acme-gh",
        sourceJobId: "4000777",
        facts: { fullListingRead: true, atsProvider: "greenhouse" },
      });
      const card = makeJob({
        title: "Site Reliability Engineer",
        company: "Company not stated",
        url: "https://board.example/listing/sre-4",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/4000777",
        sourceId: "board",
      });
      const store = run(mode, [[ats], [card]]);
      expect(groups(store)).toEqual([[ats.url, card.url].sort()]);
    });

    it("joins a board copy of one posting on a shared form to that posting only", () => {
      const form = "https://boards.greenhouse.io/acme/jobs/4000001";
      const berlin = makeJob({
        title: "Software Engineer",
        company: "Acme",
        location: "Berlin",
        url: "https://acme.example/careers/11111111-1111-4111-8111-111111111111",
        applyUrl: form,
        sourceId: "acme-direct",
      });
      const london = makeJob({
        title: "Software Engineer",
        company: "Acme",
        location: "London",
        url: "https://acme.example/careers/22222222-2222-4222-8222-222222222222",
        applyUrl: form,
        sourceId: "acme-direct",
      });
      // The board names the London posting's own page as its destination.
      const boardCopy = makeJob({
        title: "Software Engineer",
        company: "Acme",
        location: "London",
        url: "https://board.example/listing/acme-swe-london",
        applyUrl: london.url,
        sourceId: "board",
      });
      const store = run(mode, [[berlin], [london], [boardCopy]]);
      expect(groups(store)).toEqual([
        [berlin.url],
        [boardCopy.url, london.url].sort(),
      ]);
    });
  },
);

describe("requisition employer ownership", () => {
  it("lets only a UUID join a missing or longer employer name", async () => {
    const { compatibleRequisitionEmployer } = await import("./requisition-ids");
    const uuid = "44444444-4444-4444-8444-444444444444";
    expect(
      compatibleRequisitionEmployer("Nebius", "Nebius Group", "5076472101"),
    ).toBe(true);
    expect(
      compatibleRequisitionEmployer(
        "RD Station",
        "RD Station - Sourcing",
        "8928911002",
      ),
    ).toBe(true);
    expect(
      compatibleRequisitionEmployer("Vercel", "Vercel Inc.", "6231864004"),
    ).toBe(true);
    expect(
      compatibleRequisitionEmployer("Meta", "Meta Financial Group", "r12345"),
    ).toBe(false);
    expect(
      compatibleRequisitionEmployer("Meta", "Meta Financial Group", uuid),
    ).toBe(true);
    expect(
      compatibleRequisitionEmployer("Company not stated", "Acme", "12345"),
    ).toBe(false);
    expect(compatibleRequisitionEmployer("", "Acme", "12345")).toBe(false);
    expect(
      compatibleRequisitionEmployer("Company not stated", "Acme", uuid),
    ).toBe(true);
    expect(compatibleRequisitionEmployer("Acme", "Globex", uuid)).toBe(false);
  });
});

describe("startup untangle and requisition numbers", () => {
  it("lets go of another employer's board listing that only shares the job's number", () => {
    const store = open();
    const acme = makeJob({
      title: "Backend Engineer",
      company: "Acme",
      url: "https://acme.example/careers/jobs/12345",
      sourceId: "acme-direct",
    });
    const [id] = store.saveFoundJobs({ searchId: "s1", jobs: [acme] }).added;
    // An earlier rule joined two listings of one board to it: one is another
    // employer's posting that happens to carry the board's number 12345.
    for (const url of [
      "https://board.example/jobs/12345",
      "https://board.example/jobs/777",
    ]) {
      store
        .sql(
          `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
           VALUES (?, ?, 'board.example', 'board', 'board.example', NULL, 1)`,
        )
        .run(id!, url);
    }
    expect(store.mergeSamePostings().untangled).toEqual([{ id, released: 2 }]);
    expect(store.getJob(id!)!.sightings.map((s) => s.url)).toEqual([acme.url]);
  });

  it("keeps the employer's own ATS posting of the job while letting go of the rest", () => {
    const store = open();
    const acme = makeJob({
      title: "Backend Engineer",
      company: "Acme",
      url: "https://acme.example/careers/jobs/4000123",
      sourceId: "acme-direct",
    });
    const [id] = store.saveFoundJobs({ searchId: "s1", jobs: [acme] }).added;
    for (const [url, site] of [
      ["https://boards.greenhouse.io/acme/jobs/4000123", "greenhouse"],
      ["https://board.example/jobs/4000123", "board.example"],
      ["https://board.example/jobs/777", "board.example"],
    ] as const) {
      store
        .sql(
          `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
           VALUES (?, ?, ?, 'x', 'x', NULL, 1)`,
        )
        .run(id!, url, site);
    }
    expect(store.mergeSamePostings().untangled).toEqual([{ id, released: 2 }]);
    expect(
      store
        .getJob(id!)!
        .sightings.map((s) => s.url)
        .sort(),
    ).toEqual(
      [acme.url, "https://boards.greenhouse.io/acme/jobs/4000123"].sort(),
    );
  });
});

describe("requisition numbers read from addresses", () => {
  it("reads a Workday code with a dash whole and a date at the end of a slug as no number", async () => {
    const { extractUrlRequisitionId } = await import("./requisition-ids");
    const read = (url: string) => extractUrlRequisitionId(url)?.id ?? null;
    expect(
      read(
        "https://acme.wd5.myworkdayjobs.example/Jobs/job/Raleigh/Senior-Principal-Engineer_R-060671",
      ),
    ).toBe("r-060671");
    expect(
      read(
        "https://acme.wd1.myworkdayjobs.example/Careers/job/Remote/Full-Stack-Engineer--NET-_R-100693-1",
      ),
    ).toBe("r-100693-1");
    expect(
      read(
        "https://acme.wd1.myworkdayjobs.example/Careers/job/Remote/Engineer_JR102884",
      ),
    ).toBe("jr102884");
    for (const date of ["301126", "20261130", "30112026"])
      expect(
        read(
          `https://acme.recruitee.example/o/backend-developer-deadline-${date}`,
        ),
      ).toBeNull();
    expect(
      read("https://acme.example/careers/account-executive-6231864004"),
    ).toBe("6231864004");
    expect(read("https://acme.example/careers/jobs/engineer-123456")).toBe(
      "123456",
    );
    expect(read("https://acme.example/jobs/301126")).toBe("301126");
  });
});

const slug = (title: string) => title.toLowerCase().replace(/\W+/gu, "-");

/** Three openings of one employer whose forms end in the same deadline date. */
function deadlineOpenings(): FoundJob[] {
  return ["Backend Developer", "Full Stack Developer", "AI Engineer"].map(
    (title, index) =>
      makeJob({
        title,
        company: "Acme",
        url: `https://board.example/jobs/${slug(title)}-67212${index}4`,
        applyUrl: `https://acme.recruitee.example/o/${slug(title)}-remote-deadline-301126`,
        sourceId: "board",
        sourceLabel: "board.example",
      }),
  );
}

const workdayUrl =
  "https://acme.wd5.myworkdayjobs.example/Jobs/job/Raleigh/Senior-Principal-Engineer_R-060671";

function workdayPosting(): FoundJob[] {
  const base = {
    title: "Senior Principal Engineer",
    company: "Acme",
    location: "Raleigh, NC",
  };
  return [
    makeJob({ ...base, url: workdayUrl, sourceId: "acme-wd" }),
    makeJob({
      ...base,
      url: "https://acme.example/careers/apply?req_id=R-060671",
      sourceId: "acme-direct",
    }),
  ];
}

/** One posting on two boards: B's sighting applies through B's own redirect. */
function boardRedirectPosting() {
  const base = { title: "Frontend Engineer", company: "Acme" };
  return {
    boardA: makeJob({
      ...base,
      url: "https://boarda.example/jobs/view/frontend-engineer-at-acme-4465391284",
      sourceId: "boarda",
      sourceLabel: "boarda.example",
    }),
    boardB: makeJob({
      ...base,
      url: "https://boardb.example/remote-jobs/remote-frontend-engineer-acme-1137410",
      applyUrl: "https://boardb.example/l/1137410",
      sourceId: "boardb",
      sourceLabel: "boardb.example",
    }),
    // Board C sends people to apply through board B's redirect.
    boardC: makeJob({
      ...base,
      url: "https://boardc.example/job/frontend-engineer-acme/",
      applyUrl: "https://boardb.example/l/1137410",
      sourceId: "boardc",
      sourceLabel: "boardc.example",
    }),
    // A different opening that happens to carry the same number on the
    // employer's own site.
    employer: makeJob({
      title: "Data Engineer",
      company: "Acme",
      url: "https://acme.example/careers/jobs/1137410",
      sourceId: "acme-direct",
    }),
  };
}

function reqKeys(store: JobStore): string[] {
  return (
    store
      .sql(
        "SELECT key FROM job_keys WHERE key >= 'req:' AND key < 'req;' ORDER BY key",
      )
      .all() as { key: string }[]
  ).map(({ key }) => key.slice(0, key.indexOf("|")));
}

describe.each(["save", "restart"] as const)(
  "employer numbers in listing and form addresses (%s)",
  (mode) => {
    it("keeps openings apart whose forms only share a deadline date", () => {
      const store = run(
        mode,
        deadlineOpenings().map((job) => [job]),
      );
      expect(groups(store)).toHaveLength(3);
      expect(reqKeys(store)).not.toContain("req:301126");
    });

    it("joins a Workday posting to the employer page naming its dashed code", () => {
      const [workday, careers] = workdayPosting();
      const store = run(mode, [[workday!], [careers!]]);
      expect(groups(store)).toEqual([[careers!.url, workday!.url].sort()]);
      expect(reqKeys(store)).toEqual(["req:r-060671"]);
    });

    it("keeps two Workday openings with neighbouring codes apart", () => {
      const [workday] = workdayPosting();
      const boston = makeJob({
        ...workday!,
        location: "Boston, MA",
        url: workday!.url
          .replace("Raleigh", "Boston")
          .replace("R-060671", "R-060672"),
      });
      const store = run(mode, [[workday!], [boston]]);
      expect(groups(store)).toHaveLength(2);
    });

    it("lets go of another board's redirect once that board's own listing joins", () => {
      const { boardB, boardC, employer } = boardRedirectPosting();
      const store = run(mode, [[boardC], [boardB], [employer]]);
      expect(groups(store)).toEqual([
        [employer.url],
        [boardB.url, boardC.url].sort(),
      ]);
    });
  },
);

describe("stale requisition keys from earlier address readings", () => {
  /** Saves each batch, writes the keys an earlier reading made, restarts. */
  function restartWith(
    batches: FoundJob[][],
    staleKeys: (ids: Map<string, number>) => [string, number][],
    earlierRows?: (store: JobStore, ids: Map<string, number>) => void,
  ): JobStore {
    const path = tempDbPath();
    const first = openJobStore(path);
    for (const jobs of batches) first.saveFoundJobs({ searchId: "s1", jobs });
    const ids = new Map(
      (
        first.sql("SELECT id, url FROM jobs").all() as {
          id: number;
          url: string;
        }[]
      ).map((row) => [row.url, row.id]),
    );
    earlierRows?.(first, ids);
    for (const [key, id] of staleKeys(ids))
      first
        .sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)")
        .run(`${key}|${id}`, id);
    first.close();
    const reopened = open(path);
    reopened.mergeSamePostings();
    return reopened;
  }

  it("drops a deadline date saved as the number of three openings", () => {
    const jobs = deadlineOpenings();
    const store = restartWith(
      jobs.map((job) => [job]),
      (ids) => jobs.map((job) => ["req:301126", ids.get(job.url)!]),
    );
    expect(groups(store)).toHaveLength(3);
    expect(reqKeys(store)).not.toContain("req:301126");
  });

  it("drops a board number left only by a redirect the job recorded, keeping the employer's", () => {
    const { boardA, boardB } = boardRedirectPosting();
    const ats = makeJob({
      title: boardA.title,
      company: "Acme",
      url: "https://boards.greenhouse.example/acme/jobs/4000777",
      sourceId: "acme-gh",
      facts: { fullListingRead: true },
    });
    const store = restartWith(
      [[boardA], [boardB], [ats]],
      (ids) => [
        ["req:1137410", ids.get(boardA.url)!],
        ["req:4000777", ids.get(boardA.url)!],
      ],
      // An earlier save recorded board B's redirect as the job's form.
      (first, ids) =>
        first
          .sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)")
          .run("url:boardb.example/l/1137410", ids.get(boardA.url)!),
    );
    expect(reqKeys(store)).toEqual(["req:4000777"]);
  });

  it("drops the bare digits of a Workday code and keeps the code and source facts", () => {
    const [workday, careers] = workdayPosting();
    const store = restartWith([[workday!]], (ids) => [
      ["req:060671", ids.get(workday!.url)!],
      // A number only the source reported, not read from any address.
      ["req:jr5555", ids.get(workday!.url)!],
    ]);
    expect(reqKeys(store)).toEqual(["req:jr5555", "req:r-060671"]);
    store.saveFoundJobs({ searchId: "s2", jobs: [careers!] });
    expect(groups(store)).toEqual([[careers!.url, workday!.url].sort()]);
  });

  it.each([false, true])(
    "drops a board redirect an earlier save paired with another board's listing (stale key=%s)",
    (staleKey) => {
      const { boardA, boardB, employer } = boardRedirectPosting();
      const store = restartWith(
        [[boardA], [boardB], [employer]],
        (ids) => (staleKey ? [["req:1137410", ids.get(boardA.url)!]] : []),
        // An earlier save gave the job board A's listing with board B's
        // redirect as its application link.
        (first, ids) =>
          first
            .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
            .run(boardB.applyUrl, ids.get(boardA.url)!),
      );
      expect(groups(store)).toEqual([
        [employer.url],
        [boardA.url, boardB.url].sort(),
      ]);
      expect(reqKeys(store)).toEqual(["req:1137410"]);
      expect(
        store
          .sql(
            `SELECT j.url FROM job_keys k JOIN jobs j ON j.id = k.job_id
           WHERE k.key >= 'req:1137410|' AND k.key < 'req:1137410}'`,
          )
          .all(),
      ).toEqual([{ url: employer.url }]);
    },
  );
});
