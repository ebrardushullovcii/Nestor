import type { FoundJob, ListingCard } from "@nestor/contracts";
import { expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createResumeStore, openJobStore, type JobStore } from "./job-store";

const url = "https://board.example/jobs/interface-engineer-101";
const job: FoundJob = {
  title: "Interface Engineer",
  company: "Own Employer",
  location: "Remote, Worldwide",
  workModes: ["remote"],
  url,
  applyUrl: url,
  sourceId: "board",
  sourceLabel: "Board",
  sourceJobId: "101",
  description: "Own employer's complete responsibilities and requirements.",
  facts: { fullListingRead: true },
  postedAt: null,
  salaryText: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  seniority: null,
  employmentType: null,
  summary: null,
};
const card: ListingCard = {
  url,
  title: job.title,
  text: "Interface Engineer\nOwn Employer\nRemote, Worldwide\n1 day ago",
  cardFingerprint: "title",
  sourceId: "board",
  sourceLabel: "Board",
  companyHint: job.company,
  locationHint: job.location,
};
function saveRead(store: JobStore, current: ListingCard, read: FoundJob): void {
  store.saveFoundJobs({
    searchId: "again",
    jobs: [
      {
        ...read,
        listingCardEvidence: {
          url: current.url,
          sourceId: current.sourceId,
          fingerprint: current.evidenceFingerprint!,
        },
      },
    ],
  });
}

test("a repaired legacy binding survives reopening the store", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-card-evidence-"));
  const file = path.join(folder, "jobs.sqlite");
  let store = openJobStore(file);
  try {
    const external = {
      ...job,
      applyUrl: "https://employer.example/application/101",
    };
    store.saveFoundJobs({ searchId: "old", jobs: [external] });
    const first = store.prepareListingCards([card]);
    expect(first.refreshUrls).toEqual([url]);
    saveRead(store, first.cards[0]!, external);
    store.close();
    store = openJobStore(file);
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([]);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an unchanged complete saved posting gets a cheap baseline; an age badge is not changed content", () => {
  const store = openJobStore(":memory:");
  try {
    store.saveFoundJobs({ searchId: "old", jobs: [job] });
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([]);
    expect(
      store.prepareListingCards([
        { ...card, text: card.text.replace("1 day ago", "2 days ago") },
      ]).refreshUrls,
    ).toEqual([]);
    expect(
      store.prepareListingCards([
        { ...card, text: `${card.text}\nNew responsibilities` },
      ]).refreshUrls,
    ).toEqual([url]);
  } finally {
    store.close();
  }
});

test.each([
  {
    description: "Different employer's duties",
    location: "Wrong country",
    applyUrl: "https://board.example/blog/applying",
  },
  { applyUrl: "https://external.example/forms/101" },
  { description: "" },
  { description: job.title },
  { description: [job.title, job.location].join("\n\n") },
  { applyUrl: null },
])("legacy suspect evidence gets one repair read: %j", (wrong) => {
  const store = openJobStore(":memory:");
  try {
    const stale = { ...job, ...wrong };
    const [id] = store.saveFoundJobs({ searchId: "old", jobs: [stale] }).added;
    const prepared = store.prepareListingCards([card]);
    expect(prepared.refreshUrls).toEqual([url]);
    // The model may legitimately confirm an external application URL, or no link.
    const repaired = {
      ...job,
      applyUrl:
        wrong.applyUrl === "https://external.example/forms/101" ||
        wrong.applyUrl === null
          ? wrong.applyUrl
          : job.applyUrl,
    };
    saveRead(store, prepared.cards[0]!, repaired);
    expect(store.getJob(id!)?.description).toBe(job.description);
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test("changed card evidence rereads once; fit changes only when the resulting listing facts changed", () => {
  const store = openJobStore(":memory:");
  try {
    const [id] = store.saveFoundJobs({ searchId: "old", jobs: [job] }).added;
    store.prepareListingCards([card]);
    store.setFit([
      { id: id!, score: 82, summary: "Same duties", reasons: [], gaps: [] },
    ]);
    const changed = { ...card, text: `${card.text}\nNew visible card text` };
    const prepared = store.prepareListingCards([changed]);
    expect(prepared.refreshUrls).toEqual([url]);
    saveRead(store, prepared.cards[0]!, job);
    expect(store.getJob(id!)).toMatchObject({ fitScore: 82, fitStale: false });
    expect(store.prepareListingCards([changed]).refreshUrls).toEqual([]);
    store.db
      .prepare("UPDATE job_details SET description=? WHERE job_id=?")
      .run("Crossed later by an old writer", id!);
    expect(store.prepareListingCards([changed]).refreshUrls).toEqual([url]);
    saveRead(store, prepared.cards[0]!, {
      ...job,
      description: "New actual listing responsibilities",
    });
    expect(store.getJob(id!)?.fitStale).toBe(true);
    expect(store.prepareListingCards([changed]).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test("a saved listing whose apply link is its board's own redirect is read once more, to follow it", () => {
  const store = openJobStore(":memory:");
  try {
    const hop = { ...job, applyUrl: "https://board.example/job/go/101/" };
    const [id] = store.saveFoundJobs({ searchId: "old", jobs: [hop] }).added;
    const first = store.prepareListingCards([card]);
    saveRead(store, first.cards[0]!, hop);
    store.setFit([
      { id: id!, score: 82, summary: "Same duties", reasons: [], gaps: [] },
    ]);
    store.db
      .prepare(
        "UPDATE job_details SET facts_json=json_set(facts_json, '$.applyLinkFollowed', json('true')) WHERE job_id=?",
      )
      .run(id!);
    // Older versions set this flag even when the board returned a refusal.
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([url]);
    saveRead(store, first.cards[0]!, {
      ...hop,
      facts: { fullListingRead: true, applyLinkFollowedUrl: null },
    });
    expect(store.getJob(id!)).toMatchObject({
      description: job.description,
      applyUrl: hop.applyUrl,
      fitScore: 82,
      fitStale: false,
    });
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([url]);
    // The board answered on the next search, even though it kept the link.
    saveRead(store, first.cards[0]!, {
      ...hop,
      facts: { fullListingRead: true, applyLinkFollowedUrl: hop.applyUrl },
    });
    expect(store.prepareListingCards([card]).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test("unchanged Direct-ATS postings (including Greenhouse null applyUrl and legacy JSON card upgrade) never enter refreshUrls while real content changes do", () => {
  const store = openJobStore(":memory:");
  try {
    const ghUrl = "https://job-boards.greenhouse.io/synthetic/jobs/7001";
    const fullDescription =
      "Backend Engineer\n\nRemote, EMEA\n\nBuild reliable distributed TypeScript APIs.";
    const legacyJsonCardText = JSON.stringify({
      id: 7001,
      title: "Backend Engineer",
      metadata: { updatedAt: "2026-12-01T00:00:00Z" },
      companyEvidence: '{"name":"Synthetic Labs"}',
    });
    const [id] = store.saveFoundJobs({
      searchId: "old",
      jobs: [
        {
          ...job,
          title: "Backend Engineer",
          company: "Synthetic Labs",
          location: "Remote, EMEA",
          workModes: ["remote"],
          url: ghUrl,
          applyUrl: null,
          sourceId: "gh-synthetic",
          sourceLabel: "Synthetic Labs",
          sourceJobId: "7001",
          employmentType: "Full-time",
          description: fullDescription,
          facts: {
            fullListingRead: true,
            listingLocation: "Remote, EMEA",
            listingCardText: legacyJsonCardText,
          },
        },
      ],
    }).added;
    store.setFit([
      { id: id!, score: 28, summary: "Earlier score", reasons: [], gaps: [] },
    ]);
    // Seed a legacy listing_card_evidence fingerprint from the old JSON card format.
    store
      .sql(
        `INSERT INTO listing_card_evidence(url,source_id,job_id,fingerprint,record_fingerprint)
         VALUES(?,?,?,?,?)`,
      )
      .run(
        "job-boards.greenhouse.io/synthetic/jobs/7001",
        "gh-synthetic",
        id!,
        "legacy-json-fingerprint",
        "legacy-record-fingerprint",
      );

    const cleanCard: ListingCard = {
      url: ghUrl,
      title: "Backend Engineer",
      text: [
        "Backend Engineer",
        "Company: Synthetic Labs",
        "Location: Remote, EMEA",
        "Work mode: Remote",
        "Employment type: Full-time",
        "Posted: 2026-11-15",
      ].join("\n"),
      cardFingerprint: "backend-engineer",
      sourceId: "gh-synthetic",
      sourceLabel: "Synthetic Labs",
      locationHint: "Remote, EMEA",
      sourceJobId: "7001",
      listingText: fullDescription,
      providerFacts: {
        company: "Synthetic Labs",
        location: "Remote, EMEA",
        workModes: ["remote"],
        employmentType: "Full-time",
        salaryText: null,
        applyUrl: null,
        postedAt: "2026-11-15T00:00:00.000Z",
      },
    };

    // Upgrading from legacy JSON card text while all material fields match -> ZERO refreshUrls,
    // silently migrates listing_card_evidence, and keeps fit_stale=0!
    const prepared = store.prepareListingCards([cleanCard]);
    expect(prepared.refreshUrls).toEqual([]);
    expect(store.getJob(id!)).toMatchObject({ fitScore: 28, fitStale: false });

    // Changing only the Posted date line still yields ZERO refreshUrls.
    expect(
      store.prepareListingCards([
        {
          ...cleanCard,
          text: cleanCard.text.replace(
            "Posted: 2026-11-15",
            "Posted: 2026-12-01",
          ),
        },
      ]).refreshUrls,
    ).toEqual([]);

    // Material description change DOES trigger refreshUrls!
    expect(
      store.prepareListingCards([
        {
          ...cleanCard,
          listingText: `${fullDescription}\nNew requirement: Rust systems experience.`,
        },
      ]).refreshUrls,
    ).toEqual([ghUrl]);

    // Material location / workMode change DOES trigger refreshUrls!
    expect(
      store.prepareListingCards([
        {
          ...cleanCard,
          providerFacts: {
            ...cleanCard.providerFacts!,
            location: "Onsite, Austin",
          },
        },
      ]).refreshUrls,
    ).toEqual([ghUrl]);
  } finally {
    store.close();
  }
});

test("cross-board sighting onto an already-complete scored job preserves canonical facts and never flips fit_stale=4 or 0 to 1", () => {
  const store = openJobStore(":memory:");
  try {
    const [id] = store.saveFoundJobs({
      searchId: "first",
      jobs: [
        {
          ...job,
          title: "Platform Engineer",
          company: "Northwind",
          location: "Remote, Europe",
          workModes: ["remote"],
          url: "https://jobs.ashbyhq.com/northwind/role-1",
          applyUrl: "https://jobs.ashbyhq.com/northwind/role-1/application",
          sourceId: "ashby",
          sourceLabel: "Northwind",
          description: "Complete direct-ATS job description.",
          facts: {
            fullListingRead: true,
            listingLocation: "Remote, Europe",
            listingCardText:
              "Platform Engineer\nCompany: Northwind\nLocation: Remote, Europe",
          },
        },
      ],
    }).added;
    store.setFit([
      { id: id!, score: 34, summary: "Low fit", reasons: [], gaps: [] },
    ]);
    store.sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?").run(id!);

    // Another aggregator board sees the exact same role with different card text/wording.
    const merged = store.saveFoundJobs({
      searchId: "repeat",
      jobs: [
        {
          ...job,
          title: "Platform Engineer",
          company: "Northwind",
          location: "Remote, Europe",
          workModes: ["remote"],
          url: "https://aggregator.example/jobs/platform-engineer-northwind",
          applyUrl: null,
          sourceId: "agg",
          sourceLabel: "Aggregator",
          sourceJobId: "agg-99",
          description: "Aggregator scraped copy with extra footer text.",
          facts: {
            fullListingRead: true,
            listingLocation: "Europe",
            listingCardText: "Platform Engineer\nAggregator\n5 days ago",
          },
        },
      ],
    });
    expect(merged.merged).toEqual([id]);
    // Canonical description & view-deferred fit_stale=4 stay untouched, and getJobForFit returns null!
    expect(store.getJob(id!)?.description).toBe(
      "Complete direct-ATS job description.",
    );
    expect(store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id!)).toEqual(
      { fit_stale: 4 },
    );
    expect(store.getJobForFit(id!)).toBeNull();

    // A SECOND sighting of the same aggregator URL (now resolved via strong url: key)
    // with edited copy must STILL preserve the canonical ATS description and fit_stale!
    const repeatMerged = store.saveFoundJobs({
      searchId: "repeat-2",
      jobs: [
        {
          ...job,
          title: "Platform Engineer (Aggregator Edit)",
          company: "Northwind",
          location: "Europe",
          workModes: ["remote"],
          url: "https://aggregator.example/jobs/platform-engineer-northwind",
          applyUrl: null,
          sourceId: "agg",
          sourceLabel: "Aggregator",
          sourceJobId: "agg-99",
          description: "Aggregator edited copy trying to overwrite ATS.",
          facts: {
            fullListingRead: true,
            listingLocation: "Europe",
            listingCardText: "Platform Engineer (Aggregator Edit)\nAggregator",
          },
        },
      ],
    });
    expect(repeatMerged.merged).toEqual([id]);
    expect(store.getJob(id!)?.title).toBe("Platform Engineer");
    expect(store.getJob(id!)?.description).toBe(
      "Complete direct-ATS job description.",
    );
    expect(store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id!)).toEqual(
      { fit_stale: 4 },
    );
  } finally {
    store.close();
  }
});

test("legacy JSON migration catches custom eligibility edits and withdrawn provider applyUrl", () => {
  const store = openJobStore(":memory:");
  try {
    const atsUrl = "https://jobs.ashbyhq.com/northwind/role-77";
    const applyUrl = `${atsUrl}/application`;
    const fullDescription =
      "Build distributed systems in TypeScript and PostgreSQL.";
    store.saveFoundJobs({
      searchId: "legacy",
      jobs: [
        {
          ...job,
          title: "Backend Engineer",
          company: "Northwind",
          location: "Remote",
          workModes: ["remote"],
          employmentType: "Full-time",
          url: atsUrl,
          applyUrl,
          sourceId: "ashby-northwind",
          sourceLabel: "Northwind",
          sourceJobId: "role-77",
          description: fullDescription,
          facts: {
            fullListingRead: true,
            listingCardText: JSON.stringify({
              id: "role-77",
              title: "Backend Engineer",
              metadata: {
                customMetadata: { "Work Authorization": "Worldwide" },
              },
            }),
          },
        },
      ],
    });

    const migratedCard: ListingCard = {
      url: atsUrl,
      title: "Backend Engineer",
      text: [
        "Backend Engineer",
        "Company: Northwind",
        "Location: Remote",
        "Work mode: remote",
        "Employment type: Full-time",
        "Work Authorization: Worldwide",
      ].join("\n"),
      cardFingerprint: "backend-77",
      sourceId: "ashby-northwind",
      sourceLabel: "Northwind",
      sourceJobId: "role-77",
      listingText: fullDescription,
      providerFacts: {
        company: "Northwind",
        location: "Remote",
        workModes: ["remote"],
        employmentType: "Full-time",
        salaryText: null,
        applyUrl,
        postedAt: null,
      },
    };

    // Sync 1: identical legacy JSON metadata migrates cleanly without refresh.
    expect(store.prepareListingCards([migratedCard]).refreshUrls).toEqual([]);

    // Sync 2: employer edits Work Authorization to US-only -> MUST trigger refresh!
    const restrictedCard: ListingCard = {
      ...migratedCard,
      text: migratedCard.text.replace(
        "Work Authorization: Worldwide",
        "Work Authorization: US only",
      ),
    };
    expect(store.prepareListingCards([restrictedCard]).refreshUrls).toEqual([
      atsUrl,
    ]);

    // Sync 3: provider withdraws previously supplied direct form applyUrl -> MUST trigger refresh!
    const withdrawnApplyCard: ListingCard = {
      ...migratedCard,
      providerFacts: {
        ...migratedCard.providerFacts!,
        applyUrl: null,
      },
    };
    expect(
      store.prepareListingCards([withdrawnApplyCard]).refreshUrls,
    ).toEqual([atsUrl]);
  } finally {
    store.close();
  }
});

test("silently migrates legacy v1 browser listing_card_evidence rows to v2 without refreshing unchanged cards while still refreshing real edits", () => {
  const store = openJobStore(":memory:");
  try {
    const browserUrl = "https://board.example.test/job/senior-ts-42";
    const browserJob: FoundJob = {
      ...job,
      title: "Senior TypeScript Engineer",
      company: "BuiltCorp",
      location: "Remote",
      workModes: ["remote"],
      url: browserUrl,
      applyUrl: null,
      sourceId: "13",
      sourceLabel: "Board",
      sourceJobId: "42",
      description:
        "Build reliable TypeScript services and React frontends for distributed teams.",
      facts: {
        fullListingRead: true,
        listingLocation: "Remote",
        listingCardText:
          "Senior TypeScript Engineer\nBuiltCorp\nRemote • Posted 9 Days Ago • Be an Early Applicant",
      },
    };
    const [id] = store.saveFoundJobs({
      searchId: "pre-690",
      jobs: [browserJob],
    }).added as [number];
    store.setFit([
      { id, score: 78, summary: "Good match", reasons: [], gaps: [] },
    ]);

    // Seed an exact pre-PR-#690 v1 evidence row (no "v2:" prefix) matching stored record_fingerprint.
    const storedRow = store
      .sql(
        `SELECT j.id,j.title,j.company,j.location,j.work_modes,j.salary_text,j.apply_url,
                d.description,d.seniority,d.employment_type,d.salary_min,d.salary_max,d.salary_currency,
                coalesce(json_extract(d.facts_json,'$.fullListingRead'),0) AS full_read
         FROM jobs j JOIN job_details d ON d.job_id=j.id WHERE j.id=?`,
      )
      .get(id);
    const recordFingerprint = createHash("sha256")
      .update(JSON.stringify(storedRow))
      .digest("hex");
    store
      .sql(
        `INSERT INTO listing_card_evidence(url,source_id,job_id,fingerprint,record_fingerprint)
         VALUES(?,?,?,?,?)`,
      )
      .run(
        "board.example.test/job/senior-ts-42",
        "13",
        id,
        "legacy-v1-hex-fingerprint",
        recordFingerprint,
      );

    // Next search returns the same browser card with only clock/applicant badges changed.
    const unchangedCard: ListingCard = {
      url: browserUrl,
      title: "Senior TypeScript Engineer",
      text: "Senior TypeScript Engineer\nBuiltCorp\nRemote • Posted 12 Days Ago • Over 100 applicants",
      cardFingerprint: "senior-ts-42",
      sourceId: "13",
      sourceLabel: "Board",
      companyHint: "BuiltCorp",
      locationHint: "Remote",
    };
    const prepared = store.prepareListingCards([unchangedCard]);
    expect(prepared.refreshUrls).toEqual([]);
    expect(store.getJob(id)).toMatchObject({ fitScore: 78, fitStale: false });

    // Evidence row was silently upgraded to v3:
    const upgraded = store
      .sql(
        "SELECT fingerprint FROM listing_card_evidence WHERE url=? AND source_id=?",
      )
      .get("board.example.test/job/senior-ts-42", "13") as {
      fingerprint: string;
    };
    expect(upgraded.fingerprint.startsWith("v3:")).toBe(true);

    // Genuine substantive card change (e.g., new US-only restriction) STILL triggers refreshUrls!
    const changedCard: ListingCard = {
      ...unchangedCard,
      text: "Senior TypeScript Engineer\nBuiltCorp\nRemote • US Only • Posted 13 Days Ago",
    };
    expect(store.prepareListingCards([changedCard]).refreshUrls).toEqual([
      browserUrl,
    ]);

    // A legacy v1/v2 card with a changed sourceJobId MUST refresh instead of silently migrating.
    store
      .sql(
        "UPDATE listing_card_evidence SET fingerprint = ? WHERE url = ? AND source_id = ?",
      )
      .run("v2:legacy-v2-hash", "board.example.test/job/senior-ts-42", "13");
    // Unchanged v2 card with applicant badge silently upgrades to v3:
    expect(
      store.prepareListingCards([
        { ...unchangedCard, sourceJobId: "42" },
      ]).refreshUrls,
    ).toEqual([]);
    // Reset to v2 and change sourceJobId -> MUST enter refreshUrls!
    store
      .sql(
        "UPDATE listing_card_evidence SET fingerprint = ? WHERE url = ? AND source_id = ?",
      )
      .run("v2:legacy-v2-hash", "board.example.test/job/senior-ts-42", "13");
    expect(
      store.prepareListingCards([
        { ...unchangedCard, sourceJobId: "9999" },
      ]).refreshUrls,
    ).toEqual([browserUrl]);
  } finally {
    store.close();
  }
});

test("resumes.saveListing keeps listing_card_evidence.record_fingerprint synced so unchanged ATS cards never re-read on next cycle", () => {
  const store = openJobStore(":memory:");
  try {
    const resumes = createResumeStore(store);
    const atsUrl = "https://jobs.ashbyhq.com/clicktest/role-99";
    const atsCard: ListingCard = {
      url: atsUrl,
      title: "Senior Full-Stack Engineer",
      text: "Senior Full-Stack Engineer\nCompany: ClickTest\nLocation: Remote\nWork mode: Remote",
      cardFingerprint: "role-99",
      sourceId: "ashby-clicktest",
      sourceLabel: "ClickTest",
      sourceJobId: "role-99",
      listingText: "Initial ATS posting description.",
      providerFacts: {
        company: "ClickTest",
        location: "Remote",
        workModes: ["remote"],
        employmentType: null,
        salaryText: null,
        applyUrl: `${atsUrl}/application`,
        postedAt: null,
      },
    };
    const [id] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: atsCard.title,
          company: "ClickTest",
          location: "Remote",
          workModes: ["remote"],
          url: atsUrl,
          applyUrl: `${atsUrl}/application`,
          sourceId: atsCard.sourceId,
          sourceLabel: atsCard.sourceLabel,
          sourceJobId: "role-99",
          description: "Initial ATS posting description.",
          facts: { fullListingRead: true, listingCardText: atsCard.text },
        },
      ],
    }).added as [number];
    const firstPrep = store.prepareListingCards([atsCard]);
    expect(firstPrep.refreshUrls).toEqual([]);
    store.setFit([
      { id, score: 84, summary: "Strong match", reasons: [], gaps: [] },
    ]);
    store.setStage([id], "shortlisted");

    // Pre-writer live verification updates description & facts via resumes.saveListing.
    resumes.saveListing(id, "Pre-writer verified live posting description.", {
      ...store.getJob(id)!.facts,
      fullListingRead: true,
      listingCardText: atsCard.text,
      keySkills: ["TypeScript", "ClickHouse"],
    });
    expect(store.getJob(id)?.fitStale).toBe(false);

    // Next search cycle sees the exact same unchanged ATS card -> ZERO refreshUrls!
    expect(store.prepareListingCards([atsCard]).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test("repeat same-board browser merge ignores volatile clock badges, applicant counters, CDN logos, and rotating Similar Jobs footers while still marking genuine edits stale on found rows", () => {
  const store = openJobStore(":memory:");
  try {
    const coreBody =
      "We are hiring a Senior Full-Stack Engineer to design, build, and scale distributed TypeScript APIs, React applications, and PostgreSQL data pipelines across our global remote engineering team. Strong ownership and production systems experience required.";
    const boardUrl = "https://board.example.test/job/fullstack-88";
    const [id] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: ["remote"],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          salaryText: "$160k - $190k",
          summary: "Build distributed TypeScript systems",
          description: [
            "![SignalCo logo](https://cdn.example.test/logos/v1.png)",
            "Posted 9 Days Ago",
            "Be an Early Applicant",
            coreBody,
            "",
            "Similar Jobs",
            "Staff Engineer at OtherCo A",
            "Backend Engineer at OtherCo B",
          ].join("\n"),
          facts: {
            fullListingRead: true,
            listingLocation: "Remote",
            listingCardText:
              "Senior Full-Stack Engineer\nSignalCo\nRemote • Posted 9 Days Ago • Be an Early Applicant",
          },
        },
      ],
    }).added as [number];
    store.setFit([
      { id, score: 86, summary: "Great fit", reasons: [], gaps: [] },
    ]);

    // Repeat same-board full read with rotating footer, updated age/applicant lines,
    // different CDN logo URL, and omitted workModes/summary/salaryText -> ZERO fit_stale!
    store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: [],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          salaryText: null,
          summary: null,
          description: [
            "![SignalCo logo](https://cdn.example.test/logos/v2-rotated.png)",
            "Posted 12 Days Ago",
            "Over 100 applicants",
            coreBody,
            "",
            "Similar Jobs",
            "Principal Engineer at DifferentCo X",
            "Frontend Architect at DifferentCo Y",
          ].join("\n"),
          facts: {
            fullListingRead: true,
            listingLocation: "Remote",
            listingCardText:
              "Senior Full-Stack Engineer\nSignalCo\nRemote • Posted 12 Days Ago • Over 100 applicants",
          },
        },
      ],
    });
    expect(store.getJob(id)).toMatchObject({
      fitScore: 86,
      fitStale: false,
      workModes: ["remote"],
      salaryText: "$160k - $190k",
      summary: "Build distributed TypeScript systems",
    });

    // Genuine material edit to the posting requirements STILL marks the `found` job fit_stale = 1!
    store.saveFoundJobs({
      searchId: "c3",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: ["remote"],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          description: `${coreBody}\nMust reside in California and hold US security clearance.`,
          facts: {
            fullListingRead: true,
            listingLocation: "Remote",
            listingCardText:
              "Senior Full-Stack Engineer\nSignalCo\nRemote • Posted 13 Days Ago",
          },
        },
      ],
    });
    expect(store.getJob(id)).toMatchObject({
      fitScore: 86,
      fitStale: true,
    });

    // Image alt-text edit and a real listing section following an embedded Similar Jobs heading
    // MUST still be detected as material edits (fit_stale = 1).
    store.setFit([
      { id, score: 86, summary: "Reset", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "c4",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: ["remote"],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          description: [
            "![US and Canada](https://cdn.example.test/badge-v1.png)",
            coreBody,
          ].join("\n"),
          facts: { fullListingRead: true },
        },
      ],
    });
    store.setFit([
      { id, score: 86, summary: "With badge", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "c5",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: ["remote"],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          description: [
            "![US only](https://cdn.example.test/badge-v2.png)",
            coreBody,
          ].join("\n"),
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(store.getJob(id)?.fitStale).toBe(true);

    // Embedded Similar Jobs block followed by a real Qualifications heading keeps the section.
    store.setFit([
      { id, score: 86, summary: "Reset 2", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "c6",
      jobs: [
        {
          ...job,
          title: "Senior Full-Stack Engineer",
          company: "SignalCo",
          location: "Remote",
          workModes: ["remote"],
          url: boardUrl,
          applyUrl: null,
          sourceId: "13",
          sourceLabel: "Board",
          sourceJobId: "88",
          description: [
            coreBody,
            "Similar Jobs",
            "Staff Engineer at OtherCo",
            "## Eligibility",
            "US work authorization required.",
          ].join("\n"),
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(store.getJob(id)?.fitStale).toBe(true);

    // Repeat merge upgrading a Workday posting apply_url to its `/apply` route persists the new URL,
    // and a verified multi-week same-board repost updates posted_at while ignoring small relative-age jitter.
    const wdPosting =
      "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_JR-1001";
    const wdApply = `${wdPosting}/apply`;
    const septDate = "2026-09-01T00:00:00.000Z";
    const decDate = "2026-12-08T00:00:00.000Z";
    const [wdId] = store.saveFoundJobs({
      searchId: "wd1",
      jobs: [
        {
          ...job,
          title: "Workday Engineer",
          company: "Acme Workday",
          location: "Remote",
          workModes: ["remote"],
          url: wdPosting,
          applyUrl: wdPosting,
          sourceId: "wd",
          sourceLabel: "Workday",
          sourceJobId: "JR-1001",
          postedAt: septDate,
          description: coreBody,
          facts: { fullListingRead: true },
        },
      ],
    }).added as [number];
    store.setFit([
      { id: wdId, score: 80, summary: "Initial", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "wd2",
      jobs: [
        {
          ...job,
          title: "Workday Engineer",
          company: "Acme Workday",
          location: "Remote",
          workModes: ["remote"],
          url: wdPosting,
          applyUrl: wdApply,
          sourceId: "wd",
          sourceLabel: "Workday",
          sourceJobId: "JR-1001",
          postedAt: decDate,
          description: coreBody,
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(store.getJob(wdId)).toMatchObject({
      applyUrl: wdApply,
      postedAt: decDate,
      fitStale: true,
    });
  } finally {
    store.close();
  }
});
