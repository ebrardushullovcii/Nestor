import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";
import { createApplicationStore } from "../../applications/application-store";
import { approveOriginalResumesForTests } from "../../job-store";
import type { JobStore } from "../../shared/store";
import { normalizeUrl } from "../../postings/urls";
import { employerApplyTarget } from "../../postings/apply-targets";
import { openJobStore } from "../../open-job-store";

function posting(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Staff Software Engineer",
    company: "ZenRows",
    location: "Remote",
    workModes: ["remote"],
    url: "https://remotive.test/remote/jobs/staff-software-engineer-1",
    applyUrl: null,
    sourceId: "remotive",
    sourceLabel: "Remotive",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build the scraping platform.",
    ...overrides,
  };
}

// The three boards that listed one ZenRows posting in the owner's search,
// each naming its place differently.
const remotive = posting({
  company: "Zenrows",
  location: "EMEA",
  applyUrl: "https://job-boards.greenhouse.test/zenrows/jobs/5028295101",
});
const builtIn = posting({
  location: "26 Locations",
  url: "https://builtin.test/job/staff-software-engineer/12096536",
  applyUrl:
    "https://builtin.test/auth/login?destination=/job/staff-software-engineer/12096536",
  sourceId: "builtin",
  sourceLabel: "Built In",
});
const himalayas = posting({
  location: "Europe (EMEA)",
  url: "https://himalayas.test/companies/zenrows/jobs/staff-software-engineer",
  sourceId: "himalayas",
  sourceLabel: "Himalayas",
  facts: { fullListingRead: true },
});
// One TeamSystem posting: a LinkedIn card and the employer's own page.
const linkedIn = posting({
  title: "DevOps Lead",
  company: "TeamSystem",
  location: "Tirana, Tirana, Albania",
  url: "https://al.linkedin.test/jobs/view/devops-lead-at-teamsystem-4480452664",
  sourceId: "linkedin",
  sourceLabel: "LinkedIn",
});
const workday = posting({
  title: "DevOps Lead",
  company: "TeamSystem",
  location: "Albania, Tirana",
  url: "https://teamsystem.wd103.workday.test/TeamSystem/job/Albania-Tirana/DevOps-Lead_JR0000001910",
  applyUrl:
    "https://teamsystem.wd103.workday.test/TeamSystem/job/Albania-Tirana/DevOps-Lead_JR0000001910/apply",
  sourceId: "url",
  sourceLabel: "Added by URL",
});

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** Saves each posting as its own job, as searches did before role matching. */
function savedSeparately(store: JobStore, jobs: FoundJob[]): number[] {
  return jobs.map((job) => {
    const id = store.saveFoundJobs({ searchId: null, jobs: [job] }).added[0]!;
    store
      .sql("DELETE FROM job_keys WHERE key >= 'role:' AND key < 'role;'")
      .run();
    return id;
  });
}

it("saves one posting listed on three boards as one job, whatever each board calls its place", () => {
  const store = open();
  const first = store.saveFoundJobs({ searchId: "s1", jobs: [remotive] });
  const later = store.saveFoundJobs({
    searchId: "s2",
    jobs: [builtIn, himalayas],
  });
  expect(later.added).toEqual([]);
  expect(later.merged).toEqual(first.added);
  const job = store.getJob(first.added[0]!)!;
  expect(job.sightings.map((sighting) => sighting.sourceLabel)).toEqual([
    "Remotive",
    "Built In",
    "Himalayas",
  ]);
  expect(job.sourceCount).toBe(3);
  // Another board's full read does not replace the saved listing's own link.
  expect(job.applyUrl).toBe(remotive.applyUrl);
  expect(job.location).toBe("EMEA");
  expect(store.stageCounts().found).toBe(1);

  const teamSystem = store.saveFoundJobs({
    searchId: "s3",
    jobs: [linkedIn, workday],
  });
  expect(teamSystem.added).toHaveLength(1);
  expect(store.getJob(teamSystem.added[0]!)?.sightings).toHaveLength(2);
});

it("keeps postings apart when their boards send applicants to different employer forms", () => {
  const store = open();
  store.saveFoundJobs({ searchId: "s1", jobs: [remotive] });
  const other = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        url: "https://otherboard.test/jobs/zenrows-staff",
        sourceId: "other",
        applyUrl: "https://jobs.lever.test/zenrows/another-opening",
      }),
    ],
  });
  expect(other.added).toHaveLength(1);
});

const firstPosting = "7cf6deb1-9994-4878-8c07-d25aa8fd3322";
const secondPosting = "5b4cfa8c-7a50-4049-83cf-8ee85123a4a4";
const employerUrl = (id: string) => `https://jobs.ats.test/zenrows/${id}`;

it.each([false, true])(
  "distinguishes employer posting IDs through discovery and reconciliation (reverse=%s)",
  (reverse) => {
    for (const location of ["Germany", "Hong Kong"]) {
      const store = open();
      const board = posting({
        location: "Germany",
        applyUrl: `${employerUrl(firstPosting)}/application?utm_source=board`,
      });
      const direct = posting({
        location,
        url: employerUrl(secondPosting),
        applyUrl: `${employerUrl(secondPosting)}/application`,
        sourceId: "ats",
        sourceJobId: secondPosting,
      });
      const jobs = reverse ? [direct, board] : [board, direct];
      const saved = store.saveFoundJobs({ searchId: null, jobs });
      expect(saved.added).toHaveLength(2);
      expect(store.mergeSamePostings().merged).toEqual([]);
      expect(store.saveFoundJobs({ searchId: null, jobs }).ids).toEqual(
        saved.ids,
      );
      for (const [index, job] of jobs.entries()) {
        expect(store.getJob(saved.ids[index]!)?.sightings).toMatchObject([
          { url: job.url },
        ]);
      }
    }
  },
);

it.each([false, true])(
  "joins a board to the normalized employer posting across locations (reverse=%s)",
  (reverse) => {
    const store = open();
    const board = posting({
      location: "Berlin",
      applyUrl: `https://jobs.ats.test/ZenRows/${firstPosting.toUpperCase()}/application/?utm_source=board`,
    });
    const direct = posting({
      location: "Remote",
      url: employerUrl(firstPosting),
      sourceId: "ats",
    });
    const jobs = reverse ? [direct, board] : [board, direct];
    const saved = store.saveFoundJobs({ searchId: null, jobs });
    expect(saved.added).toHaveLength(1);
    expect(store.mergeSamePostings().merged).toEqual([]);
    expect(store.getJob(saved.ids[0]!)?.sightings).toHaveLength(2);
  },
);

it("compares the employer destination on the saved job even when the board still shows its redirect", () => {
  const store = open();
  const board = posting({ applyUrl: `${remotive.url}/apply` });
  const [id] = store.saveFoundJobs({ searchId: null, jobs: [board] }).ids;
  store
    .sql("UPDATE jobs SET apply_url=? WHERE id=?")
    .run(`${employerUrl(firstPosting)}/application`, id!);
  const direct = posting({
    url: employerUrl(secondPosting),
    sourceId: "ats",
    applyUrl: null,
  });
  const saved = store.saveFoundJobs({ searchId: null, jobs: [direct] });
  expect(saved.added).toHaveLength(1);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(store.getJob(id!)?.applyUrl).toBe(
    `${employerUrl(firstPosting)}/application`,
  );
});

it("keeps different off-board requisitions apart even when all display facts match", () => {
  const store = open();
  const result = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({ applyUrl: employerUrl(firstPosting) }),
      posting({
        url: "https://other.test/jobs/42",
        sourceId: "other",
        applyUrl: employerUrl(secondPosting),
      }),
    ],
  });
  expect(result.added).toHaveLength(2);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it.each([false, true])(
  "keeps conflicting places apart when only one listing identifies the employer posting (reverse=%s)",
  (reverse) => {
    const store = open();
    const board = posting({
      location: "Germany",
      applyUrl: `${remotive.url}/apply`,
    });
    const direct = posting({
      location: "Netherlands / Netherlands, Netherlands",
      url: employerUrl(firstPosting),
      applyUrl: `${employerUrl(firstPosting)}/application`,
      sourceId: "ats",
    });
    const jobs = reverse ? [direct, board] : [board, direct];
    expect(store.saveFoundJobs({ searchId: null, jobs }).added).toHaveLength(2);
    expect(store.mergeSamePostings().merged).toEqual([]);
  },
);

it("distinguishes IDs on the same tenant when its name differs from the employer", () => {
  const store = open();
  const tenant = "https://ats.test/tenant-42";
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({ applyUrl: `${tenant}/123/application` }),
      posting({ url: `${tenant}/456`, sourceId: "ats" }),
    ],
  });
  expect(saved.added).toHaveLength(2);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it("uses the recorded employer posting when a board retained only its own redirect", () => {
  const store = open();
  const [applied] = store.saveFoundJobs({
    searchId: null,
    jobs: [posting({ applyUrl: `${remotive.url}/apply` })],
  }).ids;
  store.sql("INSERT INTO send_outcomes VALUES (?,?,?)").run(
    "receipt",
    String(applied),
    JSON.stringify({
      outcome: "submitted",
      evidence: [
        {
          destination: {
            origin: "https://jobs.ats.test",
            safePath: `/zenrows/${firstPosting}/confirmation`,
          },
        },
      ],
    }),
  );
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [secondPosting, firstPosting].map((id) =>
      posting({
        url: employerUrl(id),
        applyUrl: `${employerUrl(id)}/application`,
        sourceId: "ats",
        sourceJobId: id,
      }),
    ),
  });
  expect(saved.added).toHaveLength(1);
  expect(saved.ids).toEqual([saved.added[0], applied]);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(store.getJob(applied!)?.sightings).toHaveLength(2);
});

it("does not collapse a board into an earlier conflicting opening when another follows it", () => {
  const store = open();
  savedSeparately(store, [
    posting({ url: employerUrl(firstPosting), location: "Berlin" }),
    posting({ location: "Amsterdam" }),
    posting({ url: employerUrl(secondPosting), location: "Sydney" }),
  ]);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it("keeps a role apart when several saved openings share its employer and title", () => {
  const store = open();
  const ats = store.saveFoundJobs({
    searchId: "s1",
    jobs: [1, 2].map((n) =>
      posting({
        title: "DevOps Lead",
        company: "TeamSystem",
        location: n === 1 ? "Tirana" : "Milan",
        url: `https://teamsystem-ats.test/TeamSystem/job/${n}`,
        sourceId: "ats",
      }),
    ),
  });
  expect(ats.added).toHaveLength(2);
  expect(
    store.saveFoundJobs({ searchId: "s2", jobs: [linkedIn] }).added,
  ).toHaveLength(1);
});

it("joins duplicates saved before role matching, keeping applications, resumes and stage", () => {
  const store = open();
  const zen = savedSeparately(store, [remotive, builtIn, himalayas]);
  const [card, page] = savedSeparately(store, [linkedIn, workday]);
  store.setStage([card!], "shortlisted");
  // The person applied through the employer page's row.
  approveOriginalResumesForTests(store, [page!]);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [page!] } });
  const application = applications.forJobs([page!])[0]!;
  expect(store.stageCounts().found).toBe(3);

  const report = store.mergeSamePostings();
  expect(report.keptApart).toEqual([]);
  expect(report.merged).toEqual(
    expect.arrayContaining([
      { kept: zen[0], merged: zen[1] },
      { kept: zen[0], merged: zen[2] },
      { kept: page, merged: card },
    ]),
  );
  expect(report.merged).toHaveLength(3);
  expect(store.getJob(zen[1]!)).toBeNull();
  expect(store.getJob(zen[2]!)).toBeNull();
  expect(store.getJob(card!)).toBeNull();
  expect(store.getJob(zen[0]!)?.sightings).toHaveLength(3);
  expect(store.getJob(zen[0]!)?.sourceCount).toBe(3);
  const kept = store.getJob(page!)!;
  expect(kept.stage).toBe("resume");
  expect(kept.sightings).toHaveLength(2);
  expect(applications.forJobs([page!])[0]?.id).toBe(application.id);
  expect(store.stageCounts()).toMatchObject({ found: 1, shortlisted: 0 });
  // A later search finds the kept job through the merged job's own link.
  expect(store.findKnownUrls([linkedIn.url])).toEqual([linkedIn.url]);
  const again = store.saveFoundJobs({
    searchId: "s3",
    jobs: [linkedIn, posting({ ...builtIn, url: `${builtIn.url}?ref=x` })],
  });
  expect(again.added).toEqual([]);
  expect(again.merged.sort()).toEqual([zen[0]!, page!].sort());
  // Running it again changes nothing.
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });
});

it("joins the same duplicates a slice at a time as in one go", async () => {
  const joined = async (inSlices: boolean) => {
    const store = open();
    savedSeparately(store, [remotive, builtIn, himalayas]);
    savedSeparately(store, [linkedIn, workday]);
    const report = inSlices
      ? await store.mergeSamePostingsInSlices()
      : store.mergeSamePostings();
    const keys = store.sql("SELECT key, job_id FROM job_keys ORDER BY key");
    return { report, counts: store.stageCounts(), keys: keys.all() };
  };
  const inSlices = await joined(true);
  expect(inSlices.report?.merged).toHaveLength(3);
  expect(inSlices).toEqual(await joined(false));
});

it("leaves two jobs apart when each already has its own application, and says so", () => {
  const store = open();
  const ids = savedSeparately(store, [remotive, builtIn]);
  approveOriginalResumesForTests(store, ids);
  createApplicationStore(store).applyJobs({ selection: { ids } });
  const report = store.mergeSamePostings();
  expect(report.merged).toEqual([]);
  expect(report.keptApart).toHaveLength(1);
  expect(report.keptApart[0]?.ids).toEqual(ids);
  expect(report.keptApart[0]?.tables).toEqual(
    expect.arrayContaining(["applications", "resumes"]),
  );
  expect(store.getJob(ids[0]!)).not.toBeNull();
  expect(store.getJob(ids[1]!)).not.toBeNull();
});

it("counts only another site's application form as an employer target", () => {
  expect(
    employerApplyTarget(
      "https://al.linkedin.com/jobs/view/devops-lead-1",
      "https://www.linkedin.com/jobs/view/devops-lead-1/apply?trk=x",
    ),
  ).toBeNull();
  expect(employerApplyTarget(builtIn.url, builtIn.applyUrl)).toBeNull();
  expect(employerApplyTarget(remotive.url, remotive.applyUrl)).toBe(
    "job-boards.greenhouse.test/zenrows/jobs/5028295101",
  );
  expect(
    employerApplyTarget(remotive.url, "https://zenrows.test/careers"),
  ).toBeNull();
});

// The owner's arbeitnow listings once all named one blog article as their
// apply link, and We Work Remotely's all named its account sign-up page.
const arbeitnow = (company: string, slug: string, title: string) =>
  posting({
    title,
    company,
    location: "Berlin, Germany",
    url: `https://www.arbeitnow.test/jobs/companies/${company.toLowerCase()}/${slug}`,
    applyUrl: "https://www.arbeitnow.test/blog/applying-for-german-citizenship",
    sourceId: "arbeitnow",
    sourceLabel: "arbeitnow.com",
    facts: { fullListingRead: true },
  });
const circuitHub = arbeitnow(
  "CircuitHub",
  "remote-software-engineer-operations-research-57308",
  "Software Engineer, Operations Research",
);
const javaDeveloper = arbeitnow(
  "Collaboration",
  "java-developer-berlin-44767",
  "Java Developer (m/w/d)",
);

it("keeps listings apart that share a board's own page as their apply link", () => {
  const store = open();
  const saved = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      circuitHub,
      javaDeveloper,
      ...["samsara", "squarespace"].map((company) =>
        posting({
          company,
          title: `${company} engineer`,
          url: `https://weworkremotely.test/remote-jobs/${company}-engineer`,
          applyUrl:
            "https://weworkremotely.test/job-seekers/account/register?alert=Create+an+account+to+view+full+job+details.",
          sourceId: "wwr",
        }),
      ),
    ],
  });
  expect(saved.added).toHaveLength(4);
  expect(saved.merged).toEqual([]);
  expect(store.getJob(saved.added[0]!)?.title).toBe(
    "Software Engineer, Operations Research",
  );
});

it("joins same-board copies with one employer form and keeps distinct requisitions", () => {
  const store = open();
  const form = "https://employer.example/engineering/jobs/105";
  const original = posting({
    company: "Replica Employer",
    title: "Platform Engineer",
    location: "Spain",
    sourceId: "board",
    sourceJobId: "spain",
    url: "https://board.example/jobs/spain",
    applyUrl: form,
  });
  const result = store.saveFoundJobs({
    searchId: null,
    jobs: [
      original,
      {
        ...original,
        location: "Portugal",
        url: "https://board.example/jobs/portugal",
        sourceJobId: "portugal",
        applyUrl: `${form}?utm_source=board`,
      },
      {
        ...original,
        location: "France",
        url: "https://board.example/jobs/france",
        sourceJobId: "france",
        applyUrl: "https://employer.example/engineering/jobs/106",
      },
      {
        ...original,
        company: "Other Employer",
        location: "France",
        url: "https://board.example/jobs/partner",
        sourceJobId: "partner",
      },
    ],
  });
  expect(result.added).toHaveLength(3);
  expect(store.getJob(result.ids[0]!)?.sightings).toHaveLength(2);
  expect(result.ids[0]).toBe(result.ids[1]);
  expect(result.ids[2]).not.toBe(result.ids[0]);
  expect(result.ids[3]).not.toBe(result.ids[0]);
});

it("keeps different employers apart when a board repeats its job number, and joins one employer's", () => {
  const store = open();
  const numbered = (company: string, path: string) =>
    posting({
      company,
      title: company === "Bjak" ? "Full Stack Engineer" : "IT-System Engineer",
      url: `https://www.arbeitnow.test/jobs/companies/${path}`,
      sourceId: "arbeitnow",
      sourceJobId: "250365",
    });
  const saved = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      numbered("Bjak", "bjak/full-stack-engineer-ai-systems-germany-250365"),
      numbered("think about IT GmbH", "think/it-system-engineer-bochum-250365"),
    ],
  });
  expect(saved.added).toHaveLength(2);
  // One LinkedIn posting under two wordings of its address is one job.
  const linkedInSlugs = [
    "confirme-java-4474772284",
    "confirme-java-angular-4474772284",
  ].map((slug) =>
    posting({
      company: "Sopra Steria",
      title: "Développeur Fullstack",
      url: `https://fr.linkedin.test/jobs/view/${slug}`,
      sourceId: "linkedin",
      sourceJobId: "4474772284",
    }),
  );
  expect(
    store.saveFoundJobs({ searchId: "s2", jobs: linkedInSlugs }).added,
  ).toHaveLength(1);
});

it("does not take a board's tracking parameters for one employer form", () => {
  const store = open();
  const saved = store.saveFoundJobs({
    searchId: "s1",
    jobs: ["Senior QA Automation Engineer", "Senior Fullstack Developer"].map(
      (title, n) =>
        posting({
          company: "Proxify AB",
          title,
          url: `https://weworkremotely.test/listings/proxify-${n}`,
          applyUrl:
            "https://career.proxify.test/apply?utm_source=weworkremotely&utm_medium=job_posting",
          sourceId: "wwr",
        }),
    ),
  });
  expect(saved.added).toHaveLength(2);
});

/** What the old apply-link key left behind: other listings on one job, and its facts rewritten. */
function tangle(store: JobStore, id: number, others: FoundJob[]): void {
  for (const other of others) {
    store
      .sql(
        `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
         VALUES (?, ?, 'board', ?, ?, NULL, 1)`,
      )
      .run(id, other.url, other.sourceId, other.sourceLabel);
    store
      .sql("INSERT INTO job_keys (key, job_id) VALUES (?, ?)")
      .run(`url:${other.url.replace(/^https:\/\//u, "")}`, id);
    store
      .sql(
        `INSERT INTO listing_card_evidence (url, source_id, job_id, fingerprint, record_fingerprint)
         VALUES (?, ?, ?, 'card', 'record')`,
      )
      .run(other.url, other.sourceId, id);
  }
  store
    .sql(
      "INSERT INTO job_keys (key, job_id) VALUES ('id:arbeitnow:44767', ?), ('role:collaboration|java developer m w d|' || ?, ?)",
    )
    .run(id, id, id);
  store
    .sql(
      "UPDATE jobs SET title = 'Java Developer (m/w/d)', company = 'Collaboration', apply_url = ? WHERE id = ?",
    )
    .run(`${javaDeveloper.url}/apply`, id);
}

it("lets a job go of listings a shared board page joined to it, so each is read and saved again", () => {
  const store = open();
  const [own] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [circuitHub],
  }).added;
  const zen = store.saveFoundJobs({
    searchId: "s1",
    jobs: [remotive, builtIn, himalayas],
  }).added[0]!;
  const elsewhere = posting({
    company: "virtual7",
    title: "Senior Java Fullstack Developer",
    url: "https://de.linkedin.test/jobs/view/senior-java-fullstack-developer-4471681305",
    sourceId: "linkedin",
  });
  tangle(store, own!, [
    javaDeveloper,
    arbeitnow("0g", "remote-product-engineer-96085", "Product Engineer"),
    elsewhere,
  ]);
  expect(store.getJob(own!)?.sightings).toHaveLength(4);

  const report = store.mergeSamePostings();
  expect(report.untangled).toEqual([{ id: own, released: 3 }]);
  const job = store.getJob(own!)!;
  expect(job.sightings.map((sighting) => sighting.url)).toEqual([
    circuitHub.url,
  ]);
  // The tangled listing's link was cleared, and circuitHub's own /blog/ apply link
  // is rejected as a generic non-posting URL rather than stored as apply_url.
  expect(job.applyUrl).toBeNull();
  // A job whose listings are one per board is left alone.
  expect(store.getJob(zen)?.sightings).toHaveLength(3);
  expect(
    store
      .sql("SELECT count(*) AS n FROM listing_card_evidence WHERE job_id = ?")
      .get(own!),
  ).toEqual({ n: 0 });

  // The next search saves each released listing as its own job, and its own
  // page gives the applied job back its facts.
  const again = store.saveFoundJobs({
    searchId: "s2",
    jobs: [javaDeveloper, elsewhere, circuitHub],
  });
  expect(again.added).toHaveLength(2);
  expect(again.merged).toEqual([own]);
  expect(store.getJob(own!)).toMatchObject({
    title: "Software Engineer, Operations Research",
    company: "CircuitHub",
  });
  expect(store.mergeSamePostings().untangled).toEqual([]);
});

it("keeps one posting's sightings on a board's country hosts together", () => {
  const store = open();
  const id = store.saveFoundJobs({ searchId: "s1", jobs: [linkedIn] })
    .added[0]!;
  store
    .sql(
      `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
       VALUES (?, ?, 'de.linkedin.test/jobs', 'linkedin', 'LinkedIn', NULL, 1)`,
    )
    .run(id, `${linkedIn.url.replace("al.", "de.")}?position=3&refId=x`);
  // We Work Remotely files one posting under two sections.
  store
    .sql(
      `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
       VALUES (?, ?, 'de.linkedin.test/jobs', 'linkedin', 'LinkedIn', NULL, 1)`,
    )
    .run(id, linkedIn.url.replace("/jobs/view/", "/jobs/collections/"));
  expect(store.mergeSamePostings().untangled).toEqual([]);
  expect(store.getJob(id)?.sightings).toHaveLength(3);
});

it("merges a redirected listing URL into the existing saved job and keeps it tied across restarts", () => {
  const store = open();
  const oldUrl = "https://board.test/limitless/full-stack-engineer";
  const newUrl = "https://board.test/jobs?id=72023";
  const applyUrl = "https://board.test/apply-form?id=72023";
  const initial = posting({
    title: "Full-stack Developer / Software Engineer",
    company: "Limitless Outsourcing",
    location: "Prishtinë, Kosovë",
    url: oldUrl,
    applyUrl,
    sourceId: "3",
    sourceLabel: "Board",
  });
  const [id] = store.saveFoundJobs({ searchId: "s1", jobs: [initial] }).added;
  store.setStage([id!], "shortlisted");

  // Later search reads oldUrl which redirects to newUrl.
  const redirected = posting({
    ...initial,
    location: "Prishtinë",
    url: newUrl,
    sourceJobId: "72023",
    listingCardEvidence: {
      url: oldUrl,
      sourceId: "3",
      fingerprint: "fp-redirected",
    },
    facts: { fullListingRead: true },
  });
  const second = store.saveFoundJobs({ searchId: "s2", jobs: [redirected] });
  expect(second.added).toEqual([]);
  expect(second.merged).toEqual([id]);
  expect(store.stageCounts().shortlisted).toBe(1);
  expect(store.stageCounts().found).toBe(0);
  expect(store.findKnownUrls([oldUrl, newUrl])).toEqual([oldUrl, newUrl]);
  const saved = store.getJob(id!)!;
  expect(saved.sightings.map((s) => s.url).sort()).toEqual(
    [newUrl, oldUrl].sort(),
  );

  // Startup reconciliation must not untangle a proven redirect sighting.
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });
  expect(store.findKnownUrls([oldUrl, newUrl])).toEqual([oldUrl, newUrl]);
  expect(store.getJob(id!)?.sightings).toHaveLength(2);
});

it("reconciles pre-existing redirect duplicates linked by listing_card_evidence without merging distinct roles", () => {
  const store = open();
  const oldUrl = "https://board.test/limitless/full-stack-engineer";
  const newUrl = "https://board.test/jobs?id=72023";
  const applyUrl = "https://board.test/apply-form?id=72023";
  const [older] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        title: "Full-stack Developer / Software Engineer",
        company: "Limitless Outsourcing",
        location: "Prishtinë, Kosovë",
        url: oldUrl,
        applyUrl,
        sourceId: "3",
        sourceLabel: "Board",
      }),
    ],
  }).added;
  const [newer] = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        title: "Full-stack Developer / Software Engineer",
        company: "Limitless Outsourcing",
        location: "Prishtinë",
        url: newUrl,
        applyUrl,
        sourceId: "3",
        sourceLabel: "Board",
        sourceJobId: "72023",
      }),
    ],
  }).added;
  expect(older).not.toBe(newer);
  // Pre-fix bug: listing_card_evidence recorded oldUrl pointing at newer.
  store
    .sql(
      `INSERT INTO listing_card_evidence (url, source_id, job_id, fingerprint, record_fingerprint)
       VALUES (?, '3', ?, 'card', 'record')`,
    )
    .run("board.test/limitless/full-stack-engineer", newer!);

  const report = store.mergeSamePostings();
  expect(report.untangled).toEqual([]);
  expect(report.keptApart).toEqual([]);
  expect(report.merged).toEqual([{ kept: older, merged: newer }]);
  expect(store.getJob(newer!)).toBeNull();
  expect(store.findKnownUrls([oldUrl, newUrl])).toEqual([oldUrl, newUrl]);
  // Running again stays clean and keeps both sightings tied.
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });
  expect(store.getJob(older!)?.sightings).toHaveLength(2);
});

it("merges via alternateUrls even without listingCardEvidence and bridges two pre-existing redirect rows", () => {
  const store = open();
  const oldUrl = "https://board.test/old-co/platform-engineer";
  const newUrl = "https://board.test/new-co/platform-engineer";
  const [first] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        title: "Platform Engineer",
        company: "Old Co GmbH",
        url: oldUrl,
        sourceId: "board",
      }),
    ],
  }).added;
  const [second] = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        title: "Platform Engineer",
        company: "New Co GmbH",
        url: newUrl,
        sourceId: "board",
      }),
    ],
  }).added;
  expect(first).not.toBe(second);

  // A subsequent read sees oldUrl redirect to newUrl under the renamed employer.
  const bridged = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      posting({
        title: "Platform Engineer",
        company: "New Co GmbH",
        url: newUrl,
        alternateUrls: [oldUrl],
        sourceId: "board",
        facts: { fullListingRead: true },
      }),
    ],
  });
  expect(bridged.added).toEqual([]);
  expect(bridged.merged).toEqual([first]);
  expect(store.getJob(second!)).toBeNull();
  expect(store.findKnownUrls([oldUrl, newUrl])).toEqual([oldUrl, newUrl]);
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });
});

it("rejects generic login/auth/error/blog apply URLs at save time and clears legacy ones on merge", () => {
  const store = open();
  const junkUrls = [
    "https://account.board.test/continue?continue=https://board.test/jobs/1",
    "https://accounts.board.test/signin?redirect=/apply",
    "https://auth.employer.test/authorize?return_to=/jobs/2",
    "https://login.employer.test/?next=/careers",
    "https://board.test/oops",
    "https://board.test/404",
    "https://board.test/not-found",
    "https://board.test/jobs/role?not_found=true",
    "https://board.test/login",
    "https://board.test/sign-in",
    "https://board.test/blog/how-to-apply",
  ];
  const saved = store.saveFoundJobs({
    searchId: "s1",
    jobs: junkUrls.map((junk, idx) =>
      posting({
        title: `Engineer ${idx}`,
        company: `Employer ${idx}`,
        url: `https://board.test/jobs/valid-role-${idx}`,
        applyUrl: junk,
        sourceId: "board",
      }),
    ),
  });
  expect(saved.added).toHaveLength(junkUrls.length);
  for (const id of saved.added) {
    const job = store.getJob(id)!;
    expect(job.url).toMatch(/^https:\/\/board\.test\/jobs\/valid-role-/);
    expect(job.applyUrl).toBeNull();
  }
  expect(store.findKnownUrls(junkUrls)).toEqual([]);

  // Seed legacy junk apply_url + junk job_keys directly and verify mergeSamePostings cleans them
  // without touching valid job urls.
  const targetId = saved.added[0]!;
  store
    .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
    .run("https://account.board.test/?continue=/jobs/1", targetId);
  store
    .sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)")
    .run("url:account.board.test/?continue=/jobs/1", targetId);
  store.mergeSamePostings();
  expect(store.getJob(targetId)?.applyUrl).toBeNull();
  expect(store.getJob(targetId)?.url).toBe(
    "https://board.test/jobs/valid-role-0",
  );
  expect(
    store.findKnownUrls(["https://account.board.test/?continue=/jobs/1"]),
  ).toEqual([]);
});

it.each([
  [
    "Isar Aerospace SE",
    "isaraerospace",
    "https://job-boards.eu.greenhouse.test/isaraerospace/jobs/4999579101",
  ],
  [
    "EPAM Systems",
    "EPAM",
    "https://careers.epam.test/en/vacancy/lead-full-stack-python-software-engineer",
  ],
  [
    "Aleph Alpha Research GmbH",
    "Alephalpha",
    "https://jobs.ashbyhq.test/alephalpha/2faca6ec-69bd-4e04-b055-05f24ddf0f4d/application",
  ],
])(
  "joins %s and %s only when their employer form identifies the same posting",
  (company, alternateCompany, target) => {
    const first = posting({ company, applyUrl: target });
    const second = posting({
      company: alternateCompany,
      url: "https://otherboard.test/jobs/staff-engineer",
      sourceId: "otherboard",
      applyUrl: `${target}?utm_source=otherboard`,
    });
    const legacy = open();
    const [kept, merged] = savedSeparately(legacy, [
      { ...first, applyUrl: null },
      { ...second, applyUrl: null },
    ]);
    for (const [id, applyUrl] of [
      [kept, first.applyUrl],
      [merged, second.applyUrl],
    ]) {
      legacy
        .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run(applyUrl!, id!);
    }
    expect(legacy.mergeSamePostings().merged).toEqual([{ kept, merged }]);

    const store = open();
    const result = store.saveFoundJobs({
      searchId: null,
      jobs: [first, second],
    });
    expect(result.added).toHaveLength(1);
    expect(result.merged).toEqual(result.added);
  },
);

it.each([
  "https://employer.test/#careers",
  "mailto:careers@employer.test?subject=Application",
])("keeps separate openings with the same shared apply link %s", (applyUrl) => {
  const store = open();
  const result = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({ title: "Backend Engineer", applyUrl }),
      posting({
        title: "Platform Engineer",
        url: "https://otherboard.test/jobs/platform",
        applyUrl,
      }),
    ],
  });
  expect(result.added).toHaveLength(2);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it("rebuilds mixed-case job_keys and merges exact canonical-URL duplicate pairs preserving stage rank and ledger records", () => {
  const store = open();
  const uuid = "e6924f60-a1b2-4c3d-9e8f-1234567890ab";
  const now = Date.now();
  const insertRawJob = (input: {
    stage: string;
    title: string;
    company: string;
    url: string;
    applyUrl?: string | null;
  }) => {
    const id = (
      store
        .sql(
          `INSERT INTO jobs (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
           VALUES (?, ?, ?, ?, 'Remote', ?, ?, 'Board', ?, ?) RETURNING id`,
        )
        .get(
          input.stage,
          now,
          input.title,
          input.company,
          now,
          now,
          input.url,
          input.applyUrl ?? null,
        ) as { id: number }
    ).id;
    store
      .sql(
        "INSERT INTO job_details (job_id, description) VALUES (?, 'Listing')",
      )
      .run(id);
    return id;
  };

  // Pair 1: Already-applied Job (mixed-case ElevenLabs) vs active duplicate in stage='resume'
  // that has its own resumes row (no application) on the exact same Ashby posting.
  const appliedId = insertRawJob({
    stage: "applied",
    title: "Staff Software Engineer",
    company: "ElevenLabs",
    url: `https://jobs.ashbyhq.test/ElevenLabs/${uuid}`,
  });
  const dupResumeId = insertRawJob({
    stage: "resume",
    title: "Staff Software Engineer",
    company: "ElevenLabs",
    url: `https://jobs.ashbyhq.test/elevenlabs/${uuid}/application`,
  });
  store
    .sql("INSERT INTO job_keys (key, job_id) VALUES (?, ?), (?, ?)")
    .run(
      `url:jobs.ashbyhq.test/ElevenLabs/${uuid}`,
      appliedId,
      `url:jobs.ashbyhq.test/elevenlabs/${uuid}`,
      dupResumeId,
    );
  store
    .sql(
      `INSERT INTO resumes (job_id, level, state, updated_at, approved_at)
       VALUES (?, 'tailored', 'ready', ?, ?), (?, 'tailored', 'ready', ?, ?)`,
    )
    .run(appliedId, now, now, dupResumeId, now, now);
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)`,
    )
    .run(appliedId, now, now, now);

  // Pair 2: Unapplied exact ATS duplicate pair (shortlisted vs found, mixed case)
  const foundId = insertRawJob({
    stage: "found",
    title: "Backend Engineer",
    company: "Checkly",
    url: `https://jobs.ashbyhq.test/Checkly/${uuid.toUpperCase()}`,
  });
  const shortlistedId = insertRawJob({
    stage: "shortlisted",
    title: "Backend Engineer",
    company: "Checkly",
    url: `https://jobs.ashbyhq.test/checkly/${uuid}/application?utm_source=feed`,
  });

  // Pair 3: Both have their own applications -> MUST stay apart so no application/tracker is lost.
  const appA = insertRawJob({
    stage: "applied",
    title: "Infra Engineer",
    company: "Acme",
    url: "https://jobs.ashbyhq.test/Acme/11111111-1111-1111-1111-111111111111",
  });
  const appB = insertRawJob({
    stage: "resume",
    title: "Infra Engineer",
    company: "Acme",
    url: "https://jobs.ashbyhq.test/acme/11111111-1111-1111-1111-111111111111/application",
  });
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?), (?, 'autonomous_submit', 'queued', 1, ?, ?, NULL)`,
    )
    .run(appA, now, now, now, appB, now, now);

  const report = store.mergeSamePostings();
  expect(report.merged).toEqual(
    expect.arrayContaining([
      { kept: appliedId, merged: dupResumeId },
      { kept: shortlistedId, merged: foundId },
    ]),
  );
  expect(report.keptApart).toHaveLength(1);
  expect(report.keptApart[0]?.ids).toEqual([appA, appB]);
  expect(report.keptApart[0]?.tables).toEqual(
    expect.arrayContaining(["applications", "tracker"]),
  );

  expect(store.getJob(dupResumeId)).toBeNull();
  expect(store.getJob(appliedId)?.stage).toBe("applied");
  expect(store.getJob(foundId)).toBeNull();
  expect(store.getJob(shortlistedId)?.stage).toBe("shortlisted");
  expect(store.getJob(appA)).not.toBeNull();
  expect(store.getJob(appB)).not.toBeNull();

  // Stage counts and tracker counts stay in exact parity.
  const actualStageCounts = store
    .sql("SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage")
    .all();
  const storedStageCounts = store
    .sql("SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage")
    .all();
  expect(storedStageCounts).toEqual(actualStageCounts);

  const actualTrackerCounts = store
    .sql(
      "SELECT status, COUNT(*) AS n FROM tracker GROUP BY status ORDER BY status",
    )
    .all();
  const storedTrackerCounts = store
    .sql("SELECT status, n FROM tracker_counts WHERE n > 0 ORDER BY status")
    .all();
  expect(storedTrackerCounts).toEqual(actualTrackerCounts);

  // Mixed-case key was rebuilt to canonical lowercase form.
  expect(
    store
      .sql(
        "SELECT key, job_id FROM job_keys WHERE job_id = ? AND key LIKE 'url:%'",
      )
      .all(appliedId),
  ).toEqual([
    { key: `url:jobs.ashbyhq.test/elevenlabs/${uuid}`, job_id: appliedId },
  ]);

  // Idempotent on second run.
  const secondReport = store.mergeSamePostings();
  expect(secondReport.untangled).toEqual([]);
  expect(secondReport.merged).toEqual([]);
  expect(secondReport.keptApart).toHaveLength(1);
  expect(secondReport.keptApart[0]?.ids).toEqual([appA, appB]);
});

it("links submitted sends missing apply_url via recorded /apply and /confirmation URLs across title variants", () => {
  const store = open();
  const now = Date.now();
  const [appliedId] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        title: "Senior Full-Stack Engineer / Technical Lead",
        company: "Soundsnap",
        url: "https://himalayas.test/companies/soundsnap/jobs/senior-full-stack-engineer-technical-lead",
        applyUrl: null,
        sourceId: "himalayas",
        sourceLabel: "Himalayas",
      }),
    ],
  }).added;
  store.setStage([appliedId!], "applied");
  const appId = (
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
         VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
      )
      .get(appliedId!, now, now, now) as { id: number }
  ).id;
  store
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      appId,
      JSON.stringify({
        stepReceipts: [
          {
            kind: "final",
            url: "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply",
          },
        ],
      }),
      JSON.stringify({
        pageUrl:
          "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply?utm_source=himalayas&ref=himalayas",
      }),
    );

  // Pre-existing active duplicate with "(Remote)" appended to title and base requisition apply_url
  const dupId = (
    store
      .sql(
        `INSERT INTO jobs (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
         VALUES ('found', ?, 'Senior Full-Stack Engineer / Technical Lead (Remote)', 'Soundsnap', 'Remote', ?, ?, 'Wellfound',
                 'https://wellfound.test/jobs/5034676-senior-full-stack-engineer-technical-lead-remote',
                 'https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71')
         RETURNING id`,
      )
      .get(now, now, now) as { id: number }
  ).id;
  store
    .sql("INSERT INTO job_details (job_id, description) VALUES (?, 'Listing')")
    .run(dupId);

  const report = store.mergeSamePostings();
  expect(report.merged).toEqual([{ kept: appliedId, merged: dupId }]);
  expect(store.getJob(dupId)).toBeNull();
  expect(store.getJob(appliedId!)).toMatchObject({
    stage: "applied",
    applyUrl:
      "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply",
  });
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });

  // Freshly discovered listing on another board with the same requisition URL also merges directly into appliedId.
  const fresh = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        title: "Senior Full-Stack Engineer / Technical Lead (Remote Europe)",
        company: "Soundsnap",
        url: "https://remoteok.test/jobs/soundsnap-tech-lead",
        applyUrl:
          "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/confirmation",
        sourceId: "remoteok",
        sourceLabel: "RemoteOK",
      }),
    ],
  });
  expect(fresh.added).toEqual([]);
  expect(fresh.ids).toEqual([appliedId]);
});

it("collapses legal-form agency aliases and same-board reposts while preserving distinct company requisitions", () => {
  const store = open();
  const now = Date.now();
  const insertLegacy = (input: {
    stage?: string;
    title: string;
    company: string;
    location: string;
    url: string;
    applyUrl?: string | null;
    sourceId: string;
    sourceLabel: string;
    facts?: Record<string, unknown>;
  }) => {
    const id = (
      store
        .sql(
          `INSERT INTO jobs (stage, stage_at, title, company, location, found_at, seen_at, source_label, url, apply_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .get(
          input.stage ?? "found",
          now,
          input.title,
          input.company,
          input.location,
          now,
          now,
          input.sourceLabel,
          input.url,
          input.applyUrl ?? null,
        ) as { id: number }
    ).id;
    store
      .sql(
        "INSERT INTO job_details (job_id, description, facts_json) VALUES (?, 'Listing', ?)",
      )
      .run(id, JSON.stringify(input.facts ?? {}));
    store
      .sql(
        `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.url,
        `${new URL(input.url).host}/${new URL(input.url).pathname.split("/").find(Boolean) ?? ""}`,
        input.sourceId,
        input.sourceLabel,
        input.applyUrl ?? null,
        now,
      );
    store.sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)").run(
      `role:${input.company.toLowerCase()}|${input.title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}+#]+/gu, " ")
        .trim()}|${id}`,
      id,
    );
    return id;
  };

  // Proxify & Proxify AB: 4 copies of the exact same role across workingnomads + weworkremotely
  const prox1 = insertLegacy({
    title: "Senior Fullstack Developer (React.js / Node.js)",
    company: "Proxify",
    location: "EMEA, CET +/- 3 hours",
    url: "https://www.workingnomads.test/jobs/senior-fullstack-developer-reactjs-nodejs-proxify-1925629",
    applyUrl: "https://www.workingnomads.test/job/go/1925629/",
    sourceId: "wn",
    sourceLabel: "workingnomads",
  });
  const prox2 = insertLegacy({
    title: "Senior Fullstack Developer (React.js / Node.js)",
    company: "Proxify",
    location: "EMEA, CET +/- 3 hours",
    url: "https://www.workingnomads.test/jobs/senior-fullstack-developer-reactjs-nodejs-proxify-2007974",
    applyUrl:
      "https://career.proxify.test/apply?utm_source=workingnomads&utm_campaign=senior_fullstack&role=senior_fullstack",
    sourceId: "wn",
    sourceLabel: "workingnomads",
    facts: {
      applyLinkFollowedUrl: "https://www.workingnomads.test/job/go/2007974/",
    },
  });
  const prox3 = insertLegacy({
    stage: "shortlisted",
    title: "Senior Fullstack Developer (React.js / Node.js)",
    company: "Proxify AB",
    location: "Anywhere in the World",
    url: "https://weworkremotely.test/remote-jobs/proxify-ab-senior-fullstack-developer-react-js-node-js-6",
    applyUrl:
      "https://career.proxify.test/apply?utm_source=weworkremotely&utm_campaign=senior_fullstack&role=senior_fullstack",
    sourceId: "wwr",
    sourceLabel: "weworkremotely",
  });
  const prox4 = insertLegacy({
    title: "Senior Fullstack Developer (React.js / Node.js)",
    company: "Proxify",
    location: "Time zone: CET (+/- 3 hours)",
    url: "https://www.workingnomads.test/job/go/2007974/",
    applyUrl: null,
    sourceId: "wn",
    sourceLabel: "workingnomads",
  });

  // Canonical: distinct requisitions (distinct titles AND distinct Greenhouse job IDs) MUST remain separate.
  const canon1 = insertLegacy({
    title: "Web Developer",
    company: "Canonical",
    location: "Remote",
    url: "https://www.workingnomads.test/jobs/web-developer-canonical-1",
    applyUrl: "https://job-boards.greenhouse.test/canonical/jobs/1111111",
    sourceId: "wn",
    sourceLabel: "workingnomads",
  });
  const canon2 = insertLegacy({
    title: "Senior Web Engineer",
    company: "Canonical",
    location: "Remote",
    url: "https://www.workingnomads.test/jobs/senior-web-engineer-canonical-2",
    applyUrl: "https://job-boards.greenhouse.test/canonical/jobs/2222222",
    sourceId: "wn",
    sourceLabel: "workingnomads",
  });
  const canon3 = insertLegacy({
    title: "Senior Juju Software Engineer (Go)",
    company: "Canonical",
    location: "Remote",
    url: "https://www.workingnomads.test/jobs/senior-juju-canonical-3",
    applyUrl: "https://job-boards.greenhouse.test/canonical/jobs/5566674",
    sourceId: "wn",
    sourceLabel: "workingnomads",
  });
  const canon4 = insertLegacy({
    title: "Senior Juju Software Engineer (Go)",
    company: "Canonical",
    location: "Berlin, Germany",
    url: "https://www.arbeitnow.test/jobs/companies/canonical-managed-posts/senior-juju-424305",
    applyUrl:
      "https://job-boards.greenhouse.test/canonical_managed_posts/jobs/8372082",
    sourceId: "arbeitnow",
    sourceLabel: "arbeitnow",
  });

  const report = store.mergeSamePostings();
  expect(report.keptApart).toEqual([]);
  // Proxify copies linked by posting-level evidence (prox4 via applyLinkFollowedUrl,
  // prox2 + prox3 across boards via normalized Proxify/Proxify AB alias + shared
  // explicit role=senior_fullstack param) collapse into prox3 (shortlisted), while
  // unlinked same-board listing prox1 stays distinct.
  expect(store.getJob(prox3)?.stage).toBe("shortlisted");
  expect(store.getJob(prox3)?.sightings).toHaveLength(3);
  expect(store.getJob(prox1)).not.toBeNull();
  expect(store.getJob(prox2)).toBeNull();
  expect(store.getJob(prox4)).toBeNull();

  // All 4 distinct Canonical requisitions remain untouched.
  for (const id of [canon1, canon2, canon3, canon4]) {
    expect(store.getJob(id)).not.toBeNull();
  }

  // Second run is strictly idempotent (no untangling of collapsed reposts).
  expect(store.mergeSamePostings()).toEqual({
    untangled: [],
    merged: [],
    keptApart: [],
  });
});

it("only strips trailing /apply, /application, or /confirmation when the preceding segment carries a posting identifier", () => {
  const uuid = "15260662-5778-4c65-a2f7-e831a0dbbb71";
  expect(
    normalizeUrl(`https://soundsnap.careers-page.test/jobs/${uuid}/apply`),
  ).toBe(normalizeUrl(`https://soundsnap.careers-page.test/jobs/${uuid}`));
  expect(
    normalizeUrl(`https://jobs.ashbyhq.test/camunda/${uuid}/application`),
  ).toBe(normalizeUrl(`https://jobs.ashbyhq.test/camunda/${uuid}`));
  expect(normalizeUrl("https://ats.test/tenant/openings/application")).toBe(
    "ats.test/tenant/openings/application",
  );
  expect(normalizeUrl("https://ats.test/tenant/openings")).toBe(
    "ats.test/tenant/openings",
  );

  const store = open();
  const saved = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "Tenant Corp",
        title: "Backend Engineer",
        url: "https://ats.test/tenant/openings",
        sourceId: "ats",
        sourceJobId: "req-100",
      }),
      posting({
        company: "Tenant Corp",
        title: "Frontend Engineer",
        url: "https://ats.test/tenant/openings/application",
        sourceId: "ats",
        sourceJobId: "req-200",
      }),
    ],
  });
  expect(saved.added).toHaveLength(2);
  expect(saved.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it("never merges distinct same-board sourceJobIds or distinct city locations sharing a generic /apply portal", () => {
  const store = open();
  // 1. Two same-board jobs with identical employer, title, and location but distinct sourceJobIds.
  const sameBoard = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "Acme Agency",
        title: "Senior Platform Engineer",
        location: "Remote",
        url: "https://board.test/jobs/acme-platform-101",
        applyUrl: "https://careers.acme.test/apply",
        sourceId: "board",
        sourceJobId: "req-101",
      }),
      posting({
        company: "Acme Agency",
        title: "Senior Platform Engineer",
        location: "Remote",
        url: "https://board.test/jobs/acme-platform-202",
        applyUrl: "https://careers.acme.test/apply",
        sourceId: "board",
        sourceJobId: "req-202",
      }),
    ],
  });
  expect(sameBoard.added).toHaveLength(2);
  expect(sameBoard.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);

  // 2. Berlin and London openings pointing to the same generic /apply portal stay apart
  // across both live ingestion (same-board and cross-board) and startup merge.
  const cities = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        company: "Global Corp",
        title: "Fullstack Engineer",
        location: "Berlin, Germany",
        url: "https://board-a.test/jobs/global-berlin",
        applyUrl: "https://careers.global.test/apply",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Global Corp",
        title: "Fullstack Engineer",
        location: "London, UK",
        url: "https://board-a.test/jobs/global-london",
        applyUrl: "https://careers.global.test/apply",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Global Corp",
        title: "Fullstack Engineer",
        location: "Paris, France",
        url: "https://board-b.test/jobs/global-paris",
        applyUrl: "https://careers.global.test/apply",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(cities.added).toHaveLength(3);
  expect(cities.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(
    store.sql("SELECT key FROM job_keys WHERE key LIKE 'alias:%'").all(),
  ).toEqual([]);

  // 3. Same-title + same-location roles behind a shared generic /apply portal
  // stay distinct (both same-board and cross-board) unless posting-level
  // evidence links them.
  const sameLocPortal = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      posting({
        company: "Shared Portal Co",
        title: "Senior Backend Engineer",
        location: "Berlin, Germany",
        url: "https://board-a.test/jobs/shared-portal-team-payments",
        applyUrl: "https://careers.shared-portal.test/apply",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Shared Portal Co",
        title: "Senior Backend Engineer",
        location: "Berlin, Germany",
        url: "https://board-a.test/jobs/shared-portal-team-growth",
        applyUrl: "https://careers.shared-portal.test/apply",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Shared Portal Co",
        title: "Senior Backend Engineer",
        location: "Berlin, Germany",
        url: "https://board-b.test/jobs/shared-portal-team-infra",
        applyUrl: "https://careers.shared-portal.test/apply",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(sameLocPortal.added).toHaveLength(3);
  expect(sameLocPortal.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);

  // Same-title + same-location roles with DIFFERENT posting-level portal
  // campaign tokens also stay distinct.
  const distinctCampaigns = store.saveFoundJobs({
    searchId: "s4",
    jobs: [
      posting({
        company: "Multi Team Agency",
        title: "Senior Backend Engineer",
        location: "Remote",
        url: "https://board-a.test/jobs/mta-payments",
        applyUrl:
          "https://careers.mta.test/apply?utm_source=board_a&utm_campaign=payments_backend",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Multi Team Agency AB",
        title: "Senior Backend Engineer",
        location: "Remote",
        url: "https://board-b.test/jobs/mta-infra",
        applyUrl:
          "https://careers.mta.test/apply?utm_source=board_b&utm_campaign=infra_backend",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(distinctCampaigns.added).toHaveLength(2);
  expect(distinctCampaigns.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);
});

it("uses only the authoritative final send URL for backfill and strong keys, never absorbing an earlier Continue receipt", () => {
  const store = open();
  const now = Date.now();
  const [submittedJobId] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "Acme Corp",
        title: "Staff Engineer",
        url: "https://board-a.test/jobs/acme-2000",
        applyUrl: null,
        sourceId: "board-a",
        sourceLabel: "Board A",
      }),
    ],
  }).added;
  store.setStage([submittedJobId!], "applied");
  const appId = (
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
         VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
      )
      .get(submittedJobId!, now, now, now) as { id: number }
  ).id;
  store
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      appId,
      JSON.stringify({
        stepReceipts: [
          {
            kind: "continue",
            url: "https://careers.acme.test/jobs/999/apply",
          },
          {
            kind: "final",
            url: "https://careers.acme.test/jobs/2000/apply",
          },
        ],
      }),
      JSON.stringify({
        pageUrl: "https://careers.acme.test/jobs/2000/apply",
      }),
    );

  // Pre-existing separate requisition 999 must NOT be absorbed by submittedJobId.
  const [req999Id] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "Acme Corp",
        title: "Senior Engineer (Requisition 999)",
        url: "https://board-b.test/jobs/acme-999",
        applyUrl: "https://careers.acme.test/jobs/999",
        sourceId: "board-b",
        sourceLabel: "Board B",
      }),
    ],
  }).added;

  const report = store.mergeSamePostings();
  expect(report.merged).toEqual([]);
  expect(store.getJob(req999Id!)).not.toBeNull();
  expect(store.getJob(submittedJobId!)?.applyUrl).toBe(
    "https://careers.acme.test/jobs/2000/apply",
  );

  // Fresh ingestion of requisition 999 stays separate; requisition 2000 merges into submittedJobId.
  const fresh999 = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        company: "Acme Corp",
        title: "Senior Engineer (Requisition 999 Copy)",
        url: "https://board-c.test/jobs/acme-999-copy",
        applyUrl: "https://careers.acme.test/jobs/999",
        sourceId: "board-c",
        sourceLabel: "Board C",
      }),
    ],
  });
  expect(fresh999.ids).toEqual([req999Id]);
  expect(fresh999.ids).not.toEqual([submittedJobId]);

  const fresh2000 = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        company: "Acme Corp",
        title: "Staff Engineer (Remote)",
        url: "https://board-c.test/jobs/acme-2000-copy",
        applyUrl: "https://careers.acme.test/jobs/2000",
        sourceId: "board-c",
        sourceLabel: "Board C",
      }),
    ],
  });
  expect(fresh2000.added).toEqual([]);
  expect(fresh2000.ids).toEqual([submittedJobId]);
});

it("never collapses distinct listings behind a generic portal sharing only bare utm_campaign or campaign, while linking listings with corroborating posting evidence", () => {
  const store = open();

  // 1. Bare utm_campaign alone on a generic /apply portal must NOT collapse across boards.
  const bareUtm = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "Campaign Portal Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-a.test/jobs/campaign-portal-team-a",
        applyUrl:
          "https://careers.campaign-portal.test/apply?utm_source=board_a&utm_campaign=senior_fullstack",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Campaign Portal Co AB",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-b.test/jobs/campaign-portal-team-b",
        applyUrl:
          "https://careers.campaign-portal.test/apply?utm_source=board_b&utm_campaign=senior_fullstack",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(bareUtm.added).toHaveLength(2);
  expect(bareUtm.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);

  // 2. Bare campaign param alone on a generic /apply portal must NOT collapse either.
  const bareCampaign = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        company: "Campaign Param Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-a.test/jobs/campaign-param-team-a",
        applyUrl:
          "https://careers.campaign-param.test/apply?campaign=senior_fullstack",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Campaign Param Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-b.test/jobs/campaign-param-team-b",
        applyUrl:
          "https://careers.campaign-param.test/apply?campaign=senior_fullstack",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(bareCampaign.added).toHaveLength(2);
  expect(bareCampaign.merged).toEqual([]);
  expect(store.mergeSamePostings().merged).toEqual([]);

  // 3. Explicit posting-level param (role / job_id) DOES link across boards.
  const explicitParam = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      posting({
        company: "Explicit Param Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-a.test/jobs/explicit-param-1",
        applyUrl:
          "https://careers.explicit-param.test/apply?utm_campaign=q4&role=senior_fullstack",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Explicit Param Co Ltd",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-b.test/jobs/explicit-param-2",
        applyUrl:
          "https://careers.explicit-param.test/apply?utm_campaign=spring&role=senior_fullstack",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(explicitParam.added).toHaveLength(1);
  expect(explicitParam.merged).toEqual(explicitParam.added);

  // 4. Corroborating SPA hash route with posting ID DOES link across boards.
  const hashPosting = store.saveFoundJobs({
    searchId: "s4",
    jobs: [
      posting({
        company: "Hash Portal Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-a.test/jobs/hash-portal-1",
        applyUrl:
          "https://careers.hash-portal.test/apply?utm_campaign=q4#/jobs/req-4201",
        sourceId: "board-a",
        sourceJobId: null,
      }),
      posting({
        company: "Hash Portal Co",
        title: "Senior Fullstack Engineer",
        location: "Remote",
        url: "https://board-b.test/jobs/hash-portal-2",
        applyUrl:
          "https://careers.hash-portal.test/apply?utm_campaign=spring#/jobs/req-4201",
        sourceId: "board-b",
        sourceJobId: null,
      }),
    ],
  });
  expect(hashPosting.added).toHaveLength(1);
  expect(hashPosting.merged).toEqual(hashPosting.added);
});

it("merges exact unique ATS targets across different board titles and agency/client aliases without over-merging ambiguous portals", () => {
  const store = open();
  const now = Date.now();

  // Family 1A: Same unique Greenhouse posting ID across two boards with different titles
  // (/cloudmsg/jobs/7776635/confirmation vs /cloudmsg/jobs/7776635).
  const [msgFirst] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        company: "CloudMsg Inc",
        title: "Senior Software Engineer, Product/AI",
        url: "https://board-a.test/listings/cloudmsg-product-ai",
        applyUrl:
          "https://job-boards.greenhouse.test/cloudmsg/jobs/7776635/confirmation",
        sourceId: "board-a",
      }),
    ],
  }).added as [number];
  const msgSecond = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        company: "CloudMsg Inc",
        title: "Senior Software Engineer, Full Stack",
        url: "https://board-b.test/companies/cloudmsg/jobs/senior-full-stack",
        applyUrl: "https://job-boards.greenhouse.test/cloudmsg/jobs/7776635",
        sourceId: "board-b",
      }),
    ],
  });
  expect(msgSecond.added).toEqual([]);
  expect(msgSecond.ids).toEqual([msgFirst]);

  // Family 1B: Agency vs client alias names sharing an identical Ashby UUID path.
  const sharedUuid = "71b3c435-3520-4eae-b95a-aca9be76739f";
  const [agencyJob] = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      posting({
        company: "TalentAgency Inc.",
        title: "Senior FullStack Developer",
        url: "https://board-a.test/companies/talentagency/jobs/senior-fullstack",
        applyUrl: `https://jobs.ashbyhq.test/talentagency/${sharedUuid}/application`,
        sourceId: "board-a",
      }),
    ],
  }).added as [number];
  const clientAlias = store.saveFoundJobs({
    searchId: "s4",
    jobs: [
      posting({
        company: "ClientBrand",
        title: "Senior Full Stack Developer",
        url: "https://board-b.test/job/senior-full-stack-developer-talentagency/",
        applyUrl: `https://jobs.ashbyhq.test/talentagency/${sharedUuid}/application?utm_source=board-b`,
        sourceId: "board-b",
      }),
    ],
  });
  expect(clientAlias.added).toEqual([]);
  expect(clientAlias.ids).toEqual([agencyJob]);

  // Family 3A: Ambiguous regional portal without posting ID (Northstar /apply/europe)
  // must NEVER collapse a new Data Scientist into a submitted Frontend Engineer.
  const [frontendId] = store.saveFoundJobs({
    searchId: "s5",
    jobs: [
      posting({
        company: "Northstar",
        title: "Frontend Engineer",
        url: "https://board-a.test/listings/northstar-frontend-engineer",
        applyUrl: null,
        sourceId: "board-a",
      }),
    ],
  }).added as [number];
  store.setStage([frontendId], "applied");
  const appId = (
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
         VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
      )
      .get(frontendId, now, now, now) as { id: number }
  ).id;
  store
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      appId,
      JSON.stringify({
        stepReceipts: [
          {
            kind: "final",
            url: "https://careers.northstar.test/apply/europe",
          },
        ],
      }),
      JSON.stringify({
        pageUrl: "https://careers.northstar.test/apply/europe",
      }),
    );

  const dataSci = store.saveFoundJobs({
    searchId: "s6",
    jobs: [
      posting({
        company: "Northstar",
        title: "Data Scientist",
        url: "https://board-b.test/jobs/northstar-data-scientist",
        applyUrl: "https://careers.northstar.test/apply/europe",
        sourceId: "board-b",
      }),
    ],
  });
  expect(dataSci.added).toHaveLength(1);
  expect(dataSci.ids[0]).not.toBe(frontendId);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(store.getJob(dataSci.ids[0]!)).not.toBeNull();
});

it("keeps distinct Workday requisitions _JR102884 and _JR102885-1 separate across identical titles, locale prefixes, and board links", () => {
  const store = open();
  const req884 = posting({
    company: "EngineHost - POL",
    title: "Senior Software Engineer",
    location: "Krakow; WFH - Poland; Poland",
    url: "https://enginehost.wd1.myworkdayjobs.test/Engine_Host/job/Krakow/Senior-Software-Engineer_JR102884",
    applyUrl:
      "https://enginehost.wd1.myworkdayjobs.test/Engine_Host/job/Krakow/Senior-Software-Engineer_JR102884",
    sourceId: "workday",
    sourceJobId: null,
  });
  const req885Locale = posting({
    company: "EngineHost - POL",
    title: "Senior Software Engineer",
    location: "Krakow; WFH - Poland; Poland",
    url: "https://enginehost.wd1.myworkdayjobs.test/en-US/Engine_Host/job/Krakow/Senior-Software-Engineer_JR102885-1",
    applyUrl:
      "https://enginehost.wd1.myworkdayjobs.test/en-US/Engine_Host/job/Krakow/Senior-Software-Engineer_JR102885-1",
    sourceId: "url",
    sourceJobId: null,
  });
  const boardPointingTo885 = posting({
    company: "EngineHost - POL",
    title: "Senior Software Engineer",
    location: "Krakow; WFH - Poland; Poland",
    url: "https://board-a.test/remote/jobs/enginehost-senior-software-engineer",
    applyUrl:
      "https://enginehost.wd1.myworkdayjobs.test/en-US/Engine_Host/job/Krakow/Senior-Software-Engineer_JR102885-1/apply",
    sourceId: "board-a",
    sourceJobId: null,
  });

  const savedDirect = store.saveFoundJobs({
    searchId: "s1",
    jobs: [req884, req885Locale],
  });
  expect(savedDirect.added).toHaveLength(2);
  const [id884, id885] = savedDirect.ids as [number, number];
  expect(id884).not.toBe(id885);

  // A board listing pointing to _JR102885-1 joins _JR102885-1 and never collapses into _JR102884.
  const savedBoard = store.saveFoundJobs({
    searchId: "s2",
    jobs: [boardPointingTo885],
  });
  expect(savedBoard.added).toEqual([]);
  expect(savedBoard.ids).toEqual([id885]);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(store.getJob(id884)?.sightings).toHaveLength(1);
  expect(store.getJob(id885)?.sightings).toHaveLength(2);

  // Even when only _JR102884 is saved directly and a board arrives pointing to locale-prefixed _JR102885-1,
  // they stay distinct openings.
  const store2 = open();
  const [only884] = store2.saveFoundJobs({
    searchId: "s1",
    jobs: [req884],
  }).added as [number];
  const separateBoard885 = store2.saveFoundJobs({
    searchId: "s2",
    jobs: [boardPointingTo885],
  });
  expect(separateBoard885.added).toHaveLength(1);
  expect(separateBoard885.ids[0]).not.toBe(only884);
  expect(store2.mergeSamePostings().merged).toEqual([]);
});
