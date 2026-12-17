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

test("an otherwise unchanged undated card recovers new publication evidence just once per source", () => {
  const store = openJobStore(":memory:");
  try {
    const prepare = (patch: Partial<ListingCard>) =>
      store.prepareListingCards([{ ...card, ...patch }]);
    saveRead(store, prepare({}).cards[0]!, job);
    const id = store.listJobs({ stage: "found" }).rows[0]!.id;
    store.setFit([{ id, score: 82, summary: "Previous fit", reasons: [], gaps: [] }]);
    const seen = "2026-12-05T15:00:00.000Z";
    const label = { postedAtText: "1 day ago", postedAtObservedAt: seen };
    const age = prepare(label);
    expect(age.refreshUrls).toEqual([url]);
    expect(prepare(label).refreshUrls).toEqual([url]); // A failed read remains recoverable.
    saveRead(store, age.cards[0]!, { ...job, facts: { ...job.facts,
      postingDateEvidence: { card: { text: label.postedAtText, observedAt: seen } },
    } });
    expect(store.getJob(id)?.postedAt).toBeNull();
    expect(store.getJob(id)?.fitStale).toBe(true);
    store.setFit([{ id, score: 81, summary: "Updated fit", reasons: [], gaps: [] }]);
    const later = { postedAtText: "2 days ago", postedAtObservedAt: "2026-12-06T15:00:00.000Z" };
    expect(prepare(later).refreshUrls).toEqual([]);
    expect(store.getJob(id)?.fitStale).toBe(false);
    const dated = { postedAt: "2026-12-04T11:00:00.000Z" };
    const absolute = prepare(dated);
    expect(absolute.refreshUrls).toEqual([url]);
    saveRead(store, absolute.cards[0]!, { ...job, ...dated });
    expect(store.getJob(id)?.postedAt).toBe(dated.postedAt);
    expect(store.getJob(id)?.facts.postingDateEvidence?.card?.observedAt).toBe(seen);
    expect(prepare(dated).refreshUrls).toEqual([]);
    expect(prepare({ ...later, postedAt: "2026-12-04T12:00:00.000Z" }).refreshUrls).toEqual([]);
  } finally {
    store.close();
  }
});

test.each([
  ["Hiring only in Austria", "Hiring only in Spain"],
  ["Hiring only in Austria", ""],
  ["Workplace\nRemote", "Workplace\nOffice in Riga"],
])(
  "an own full read replaces raw card evidence from %s to %s",
  (before, after) => {
    const store = openJobStore(":memory:");
    try {
      const read = (listingCardText: string) =>
        store.saveFoundJobs({
          searchId: null,
          jobs: [{ ...job, facts: { fullListingRead: true, listingCardText } }],
        }).ids[0]!;
      const id = read(before);
      store.setFit([
        { id, score: 71, summary: "Prior", reasons: [], gaps: [] },
      ]);
      expect(read(after)).toBe(id);
      expect(store.getJob(id)).toMatchObject({
        fitScore: 71,
        fitStale: true,
        facts: { listingCardText: after },
      });
      expect(store.getJobForFit(id)?.facts.listingCardText).toBe(after);
      store.setFit([
        { id, score: 49, summary: "Updated", reasons: [], gaps: [] },
      ]);
      read(after);
      expect(store.getJobForFit(id)).toBeNull();
      expect(store.fitHistory(id)).toMatchObject([
        { before: { score: 71 }, after: { score: 49 } },
      ]);
    } finally {
      store.close();
    }
  },
);

test("an employer label survives a board reread and a new prose-only quote replaces it", () => {
  const store = openJobStore(":memory:");
  try {
    const read = (listingLocation: string) =>
      store.saveFoundJobs({
        searchId: null,
        jobs: [
          {
            ...job,
            facts: {
              fullListingRead: true,
              listingLocation,
              listingCardText: `Listing card location: ${listingLocation}`,
            },
          },
        ],
      }).ids[0]!;
    const id = read("Anywhere");
    const employer = {
      pageUrl: "https://employer.example/jobs/101",
      quote: "Applicants must work in Lisbon.",
      location: "Lisbon",
    };
    store.recordEmployerPageLocation(id, employer);
    store.setFit([{ id, score: 70, summary: "Prior", reasons: [], gaps: [] }]);
    read("Anywhere");
    expect(store.getJob(id)).toMatchObject({
      location: "Lisbon",
      fitStale: false,
    });
    read("Portugal and Spain");
    expect(store.getJobForFit(id)).toMatchObject({
      location: "Lisbon",
      facts: {
        listingLocation: "Portugal and Spain",
        employerPageLocation: employer,
      },
    });
    const revised = {
      pageUrl: employer.pageUrl,
      quote: "Applicants must have the right to work in Spain.",
    };
    store.recordEmployerPageLocation(id, revised);
    expect(store.getJob(id)?.facts.employerPageLocation).toEqual(revised);
    expect(store.getJob(id)?.location).toBe("Portugal and Spain");
    store.setFit([
      { id, score: 62, summary: "Updated", reasons: [], gaps: [] },
    ]);
    read("Portugal and Spain");
    expect(store.listJobs({ stage: "found" }).rows).toMatchObject([
      { id, location: "Portugal and Spain", fitStale: false },
    ]);
  } finally {
    store.close();
  }
});

test("a new employer location replaces old metadata and keeps the original board card", () => {
  const store = openJobStore(":memory:");
  try {
    const read = (jobLocations: string[], metadata: Record<string, unknown>) =>
      store.saveFoundJobs({
        searchId: null,
        jobs: [{
          ...job,
          facts: {
            ...job.facts,
            listingCardText: "Work anywhere",
            employerPosting: { pageUrl: url, title: job.title, jobLocations, metadata },
          },
        }],
      });
    const [id] = read(["Spain"], {country: "Spain"}).added as [number];
    store.setFit([{ id, score: 77, summary: "First read", reasons: [], gaps: [] }]);
    read(["Spain"], {country: "Spain"});
    expect(store.getJob(id)?.fitStale).toBe(false);
    read(["Portugal"], {});
    const saved = store.getJob(id);
    expect(saved?.facts.employerPosting).toEqual({
      pageUrl: url, title: job.title, jobLocations: ["Portugal"], metadata: {},
    });
    expect(saved?.facts.listingCardText).toBe("Work anywhere");
    expect(saved?.fitStale).toBe(true);
    expect(saved?.fitScore).toBe(77);
    store.setFit([{id,score:79,summary:"Second read",reasons:[],gaps:[]}]);
    read(["Portugal"], {});
    expect(store.getJob(id)?.fitStale).toBe(false);
    read([], {});
    expect(store.getJob(id)?.facts.employerPosting?.jobLocations).toEqual([]);
    expect(store.getJob(id)?.fitStale).toBe(true);
  } finally {
    store.close();
  }
});

test("a changed published location remains due across shortlist and undo", () => {
  const store = openJobStore(":memory:");
  try {
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [job] }).added as [
      number,
    ];
    store.setFit([{ id, score: 72, summary: "Prior", reasons: [], gaps: [] }]);
    store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...job,
          facts: { fullListingRead: true, listingLocation: "Finland only" },
        },
      ],
    });
    const move = store.moveJobs({
      selection: { ids: [id] },
      to: "shortlisted",
    });
    expect(store.getJobForFit(id)).toBeNull();
    store.undoMove(move.moveId!);
    expect(store.getJobForFit(id)).toMatchObject({
      fitScore: 72,
      fitStale: true,
      facts: { listingLocation: "Finland only" },
    });
  } finally {
    store.close();
  }
});

test("a removed vacancy remembers only the card that returned gone and rechecks each repost", () => {
  const store = openJobStore(":memory:");
  try {
    saveRead(store, store.prepareListingCards([card]).cards[0]!, job);
    const changed = { ...card, text: card.text + "\nUpdated responsibilities" };
    const other = { ...changed, url: "https://board.example/jobs/unrelated" };
    const prepare = (next: ListingCard) =>
      store.prepareListingCards([next]).refreshUrls;
    expect(prepare(changed)).toEqual([url]);
    // An interrupted read has no terminal evidence.
    expect(prepare(changed)).toEqual([url]);
    expect(store.closeFoundUrls([url], [changed, other])).toBe(1);
    expect(prepare(changed)).toEqual([]);
    expect(prepare(card)).toEqual([url]);
    expect(
      store.sql("SELECT count(*) AS n FROM listing_card_evidence").get(),
    ).toMatchObject({ n: 1 });
    const closed = { ...changed, closed: true };
    expect(prepare(closed)).toEqual([url]);
    expect(store.closeFoundUrls([url], [closed])).toBe(0);
    expect(prepare(closed)).toEqual([]);
    expect(prepare(changed)).toEqual([url]);
    expect(
      store.sql("SELECT description FROM job_details").get(),
    ).toMatchObject({ description: job.description });
  } finally {
    store.close();
  }
});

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
          postedAt: "2026-11-15T00:00:00.000Z",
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
          providerFacts: {
            ...cleanCard.providerFacts!,
            postedAt: "2026-12-01T00:00:00.000Z",
          },
          text: cleanCard.text.replace(
            "Posted: 2026-11-15",
            "Posted: 2026-12-01",
          ),
        },
      ]).refreshUrls,
    ).toEqual([]);

    // Unlike a rolling badge, a previously missing date is a real gain.
    store.sql("UPDATE jobs SET posted_at=0 WHERE id=?").run(id!);
    expect(store.prepareListingCards([cleanCard]).refreshUrls).toEqual([ghUrl]);
    saveRead(store, prepared.cards[0]!, {
      ...job,
      ...cleanCard.providerFacts!,
      sourceId: cleanCard.sourceId,
      sourceLabel: cleanCard.sourceLabel,
      sourceJobId: "7001",
      title: cleanCard.title,
      url: ghUrl,
      description: fullDescription,
      facts: { fullListingRead: true, listingCardText: cleanCard.text },
    });
    expect(store.getJob(id!)?.postedAt).toBe(cleanCard.providerFacts!.postedAt);
    expect(store.prepareListingCards([cleanCard]).refreshUrls).toEqual([]);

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
    expect(store.prepareListingCards([withdrawnApplyCard]).refreshUrls).toEqual(
      [atsUrl],
    );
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
      store.prepareListingCards([{ ...unchangedCard, sourceJobId: "42" }])
        .refreshUrls,
    ).toEqual([]);
    // Reset to v2 and change sourceJobId -> MUST enter refreshUrls!
    store
      .sql(
        "UPDATE listing_card_evidence SET fingerprint = ? WHERE url = ? AND source_id = ?",
      )
      .run("v2:legacy-v2-hash", "board.example.test/job/senior-ts-42", "13");
    expect(
      store.prepareListingCards([{ ...unchangedCard, sourceJobId: "9999" }])
        .refreshUrls,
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
    store.setFit([{ id, score: 86, summary: "Reset", reasons: [], gaps: [] }]);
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

test("prepareListingCards never schedules refresh reads for applied, shortlisted, resume, hidden, or active-application jobs", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-card-locked-"));
  const store = openJobStore(path.join(folder, "jobs.sqlite"));
  try {
    const mkJob = (slug: string, sourceJobId: string): FoundJob => ({
      ...job,
      title: `Engineer ${slug}`,
      company: "KosovaTech",
      location: "Prishtina",
      workModes: ["hybrid"],
      url: `https://board.example.test/job/${slug}`,
      applyUrl: null,
      sourceId: "board-locked",
      sourceLabel: "Board Locked",
      sourceJobId,
      description: "Initial full description.",
      facts: { fullListingRead: true },
    });

    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        mkJob("applied-1", "7422"),
        mkJob("shortlisted-1", "7423"),
        mkJob("resume-1", "7424"),
        mkJob("hidden-1", "7425"),
        mkJob("open-app-1", "7426"),
        mkJob("ledger-sent-1", "7427"),
        mkJob("found-editable-1", "7428"),
      ],
    });
    const [
      appliedId,
      shortlistedId,
      resumeId,
      hiddenId,
      openAppId,
      ledgerSentId,
      foundEditableId,
    ] = saved.added as [number, number, number, number, number, number, number];

    store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(appliedId);
    store
      .sql("UPDATE jobs SET stage = 'shortlisted' WHERE id = ?")
      .run(shortlistedId);
    store.sql("UPDATE jobs SET stage = 'resume' WHERE id = ?").run(resumeId);
    store.sql("UPDATE jobs SET stage = 'hidden' WHERE id = ?").run(hiddenId);
    store
      .sql(
        `INSERT INTO applications(job_id, mode, state, queued_at, updated_at)
         VALUES (?, 'confirm_before_submit', 'needs_you', 1000, 1000)`,
      )
      .run(openAppId);
    store
      .sql(
        `INSERT INTO send_outcomes(id, job_id, value)
         VALUES ('out-ledger-1', ?, ?)`,
      )
      .run(
        String(ledgerSentId),
        JSON.stringify({
          id: "out-ledger-1",
          jobId: String(ledgerSentId),
          outcome: "submitted",
          attemptedAt: "2026-12-09T10:00:00.000Z",
        }),
      );

    // Every card has changed LLM summary text AND null applyUrl (which used to
    // trigger refreshUrls on legacy/null-apply_url rows). Also test sourceJobId
    // matching when the board URL slug changed on an already-applied job.
    const cards: ListingCard[] = [
      {
        ...card,
        url: "https://board.example.test/job/applied-1",
        title: "Engineer applied-1",
        text: "Completely different LLM card paraphrase for applied job",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7422",
        companyHint: "KosovaTech",
      },
      {
        ...card,
        url: "https://board.example.test/job/applied-1-new-slug",
        title: "Engineer applied-1",
        text: "Same posting via sourceJobId under a new slug",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7422",
        companyHint: "KosovaTech",
      },
      {
        ...card,
        url: "https://board.example.test/job/shortlisted-1",
        title: "Engineer shortlisted-1",
        text: "Paraphrased shortlisted card",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7423",
      },
      {
        ...card,
        url: "https://board.example.test/job/resume-1",
        title: "Engineer resume-1",
        text: "Paraphrased resume card",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7424",
      },
      {
        ...card,
        url: "https://board.example.test/job/hidden-1",
        title: "Engineer hidden-1",
        text: "Paraphrased hidden card",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7425",
      },
      {
        ...card,
        url: "https://board.example.test/job/open-app-1",
        title: "Engineer open-app-1",
        text: "Paraphrased open-app card",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7426",
      },
      {
        ...card,
        url: "https://board.example.test/job/ledger-sent-1",
        title: "Engineer ledger-sent-1",
        text: "Paraphrased ledger-sent card",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7427",
      },
      {
        ...card,
        url: "https://board.example.test/job/found-editable-1",
        title: "Engineer found-editable-1",
        text: "Updated card text on an unapplied found posting",
        sourceId: "board-locked",
        sourceLabel: "Board Locked",
        sourceJobId: "7428",
      },
    ];

    const prepared = store.prepareListingCards(cards);
    expect(prepared.refreshUrls).toEqual([
      "https://board.example.test/job/found-editable-1",
    ]);
    expect(store.getJob(foundEditableId)?.stage).toBe("found");
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("volatile session sid=<uuid>, emoji/colon posted lines, bare CDN logos, long Similar Jobs footers, LLM card paraphrases, location separators, and cross-board secondary sightings stay at fit_stale=0 while preserving real edits", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-card-drift-"));
  const store = openJobStore(path.join(folder, "jobs.sqlite"));
  try {
    const coreBody =
      "Design, build, and operate high-throughput TypeScript microservices across distributed engineering teams. You will own API design, observability, automated testing, SQLite and PostgreSQL storage performance, and production reliability across European time zones.";
    const longRecommendedBlurb =
      "We are looking for a passionate engineer to help build our next-generation fintech analytics platform with modern cloud tooling, collaborative squads, and competitive equity across European time zones for fast-growing enterprise teams.";
    const longFooterNav =
      "Resources  Blog  Salary Guide  Remote Work Report  About Us  Contact  Privacy policy  Terms of service  Cookie preferences  Help Center  Report Job  View all jobs at AnotherCo  Copyright 2026 JobBoard Inc. All rights reserved.  Browse Remote Engineering Jobs  Browse Remote Product Jobs  Browse Remote Design Jobs  Browse Remote Data Jobs  Browse Remote DevOps Jobs  Browse Remote Security Jobs  Browse Remote Marketing Jobs  Browse Remote Sales Jobs";
    expect(longRecommendedBlurb.length).toBeGreaterThan(200);
    expect(longFooterNav.length).toBeGreaterThan(360);

    // 1. Rotating session sid=<uuid> on ATS redirect apply_url + emoji/colon posted line +
    //    bare CDN logo URL + long Similar Jobs footer + LLM card paraphrase + location separators
    const postingUrl = "https://board.example.test/jobs/rocket-101";
    const [id] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: "Senior Platform Engineer",
          company: "RocketShipCo",
          location: "Milan • Bari • Rome",
          workModes: ["remote"],
          url: postingUrl,
          applyUrl:
            "https://jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000?dcr_ci=RocketShipCo&sid=998bc6c9-1111-4444-8888-1234567890ab",
          sourceId: "board-a",
          sourceLabel: "Board A",
          sourceJobId: "rocket-101",
          employmentType: "Full-Time",
          salaryText: "$140k - $170k",
          summary: "Lead TypeScript platform services.",
          description: [
            "https://cdn.example.test/assets/v1-hash/company-logo.png",
            "Posted: 🕒 5 days ago",
            "Actively Hiring",
            "Easy Apply",
            "Over 100 people clicked apply",
            coreBody,
            "",
            "Similar Jobs",
            "Staff Backend Engineer at OtherCo",
            longRecommendedBlurb,
            longFooterNav,
          ].join("\n"),
          facts: {
            fullListingRead: true,
            listingLocation: "Milan • Bari • Rome",
            listingCardText:
              "Result-card summary: Senior Platform Engineer building microservices at RocketShipCo.",
            applyLinkFollowedUrl:
              "https://jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000?dcr_ci=RocketShipCo&sid=998bc6c9-1111-4444-8888-1234567890ab",
          },
        },
      ],
    }).added as [number];
    store.setFit([
      { id, score: 85, summary: "Strong match", reasons: [], gaps: [] },
    ]);

    store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Senior Platform Engineer",
          company: "RocketShipCo",
          location: "Milan, Bari, Rome",
          workModes: ["remote"],
          url: postingUrl,
          applyUrl:
            "https://jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000?dcr_ci=RocketShipCo&sid=aaaaaaaa-2222-4444-8888-abcdefabcdef",
          sourceId: "board-a",
          sourceLabel: "Board A",
          sourceJobId: "rocket-101",
          employmentType: "Full Time",
          salaryText: "$140k – $170k",
          summary: "Paraphrased summary for the same posting.",
          description: [
            "https://cdn.example.test/assets/v2-rotated/company-logo.webp",
            "Posted: an hour ago",
            "Updated: 2026-12-09",
            "Actively recruiting",
            coreBody,
            "",
            "Similar Companies Hiring",
            "Principal Systems Engineer at ThirdCo",
            `${longRecommendedBlurb} Rotating cohort copy.`,
            longFooterNav,
          ].join("\n"),
          facts: {
            fullListingRead: true,
            listingLocation: "Milan/Bari/Rome",
            listingCardText:
              "Listing card blurb: RocketShipCo is hiring a Senior Platform Engineer in Italy.",
            applyLinkFollowedUrl:
              "https://jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000?dcr_ci=RocketShipCo&sid=bbbbbbbb-3333-4444-8888-abcdefabcdef",
          },
        },
      ],
    });
    expect(store.getJob(id)).toMatchObject({
      fitScore: 85,
      fitStale: false,
    });

    // 2. Cross-board secondary sighting must NOT backfill NULL fields or flip fit_stale=1
    //    on an already-complete primary posting.
    const [atsId] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: "Database Engineer",
          company: "PrimaryATS",
          location: "Remote",
          workModes: ["remote"],
          url: "https://jobs.primary-ats.test/primaryats/db-eng-1",
          applyUrl: "https://jobs.primary-ats.test/primaryats/db-eng-1",
          sourceId: "direct-ats",
          sourceLabel: "Direct ATS",
          sourceJobId: "db-eng-1",
          salaryText: null,
          seniority: null,
          employmentType: null,
          description: coreBody,
          facts: { fullListingRead: true },
        },
      ],
    }).added as [number];
    store.setFit([
      {
        id: atsId,
        score: 88,
        summary: "Direct ATS score",
        reasons: [],
        gaps: [],
      },
    ]);
    store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Database Engineer",
          company: "PrimaryATS",
          location: "Remote",
          workModes: ["remote", "hybrid"],
          url: "https://aggregator-board.test/jobs/primaryats-db-eng",
          applyUrl: "https://jobs.primary-ats.test/primaryats/db-eng-1",
          sourceId: "agg-board",
          sourceLabel: "Aggregator",
          sourceJobId: "agg-99",
          salaryText: "$180k - $220k (estimated)",
          seniority: "Senior",
          employmentType: "Full-time",
          description: "Short aggregator snippet.",
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(store.getJob(atsId)).toMatchObject({
      fitScore: 88,
      fitStale: false,
      salaryText: null,
      seniority: null,
      employmentType: null,
      workModes: ["remote"],
    });

    // 3. Structured Key: Value card metadata change STILL fires fit_stale=1, and
    //    legacy query-keyed `?sid=42` vs `?sid=43` stays distinct.
    const [feedId] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: "Backend Developer",
          company: "FeedCo",
          location: "Remote",
          workModes: ["remote"],
          url: "https://legacy-board.example.test/posting?sid=42",
          applyUrl: "https://legacy-board.example.test/apply?sid=42",
          sourceId: "feed-board",
          sourceLabel: "Feed Board",
          sourceJobId: "42",
          description: coreBody,
          facts: {
            fullListingRead: true,
            listingCardText:
              "Backend Developer\nCompany: FeedCo\nWork Authorization: Worldwide",
          },
        },
      ],
    }).added as [number];
    store.setFit([
      { id: feedId, score: 81, summary: "Feed match", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Backend Developer",
          company: "FeedCo",
          location: "Remote",
          workModes: ["remote"],
          url: "https://legacy-board.example.test/posting?sid=42",
          applyUrl: "https://legacy-board.example.test/apply?sid=42",
          sourceId: "feed-board",
          sourceLabel: "Feed Board",
          sourceJobId: "42",
          description: coreBody,
          facts: {
            fullListingRead: true,
            listingCardText:
              "Backend Developer\nCompany: FeedCo\nWork Authorization: US only",
          },
        },
      ],
    });
    expect(store.getJob(feedId)?.fitStale).toBe(true);

    // Distinct numeric `?sid=43` on a path without a posting ID is NOT collapsed onto `?sid=42`.
    const secondLegacy = store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Frontend Developer",
          company: "OtherFeedCo",
          location: "Remote",
          workModes: ["remote"],
          url: "https://legacy-board.example.test/posting?sid=43",
          applyUrl: "https://legacy-board.example.test/apply?sid=43",
          sourceId: "feed-board",
          sourceLabel: "Feed Board",
          sourceJobId: "43",
          description: coreBody,
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(secondLegacy.added).toHaveLength(1);
    expect(secondLegacy.added[0]).not.toBe(feedId);
    // Distinct numeric `?sid=43` on a path without a UUID leaf (even if an
    // earlier path segment contains a digit like `/careers/2/apply`) is NOT
    // collapsed onto `?sid=42`.
    const pathDigitLegacy = store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Systems Programmer",
          company: "OtherFeedCo",
          location: "Remote",
          workModes: ["remote"],
          url: "https://legacy-board.example.test/careers/2/apply?sid=42",
          applyUrl: "https://legacy-board.example.test/careers/2/apply?sid=42",
          sourceId: "feed-board",
          sourceLabel: "Feed Board",
          sourceJobId: "42b",
          description: coreBody,
          facts: { fullListingRead: true },
        },
        {
          ...job,
          title: "Security Engineer",
          company: "OtherFeedCo",
          location: "Remote",
          workModes: ["remote"],
          url: "https://legacy-board.example.test/careers/2/apply?sid=43",
          applyUrl: "https://legacy-board.example.test/careers/2/apply?sid=43",
          sourceId: "feed-board",
          sourceLabel: "Feed Board",
          sourceJobId: "43b",
          description: coreBody,
          facts: { fullListingRead: true },
        },
      ],
    });
    expect(pathDigitLegacy.added).toHaveLength(2);

    // 4. En-dash vs space-hyphen-space location variance ("Poland – Remote" vs
    //    "Poland - Remote") compares equal with fit_stale = 0.
    const [dashId] = store.saveFoundJobs({
      searchId: "c1",
      jobs: [
        {
          ...job,
          title: "Distributed Systems Engineer",
          company: "DashCo",
          location: "Poland – Remote",
          workModes: ["remote"],
          url: "https://board.example.test/jobs/dash-1",
          applyUrl: "https://board.example.test/jobs/dash-1",
          sourceId: "board-a",
          sourceLabel: "Board A",
          sourceJobId: "dash-1",
          description: coreBody,
          facts: { fullListingRead: true, listingLocation: "Poland – Remote" },
        },
      ],
    }).added as [number];
    store.setFit([
      { id: dashId, score: 84, summary: "Dash match", reasons: [], gaps: [] },
    ]);
    store.saveFoundJobs({
      searchId: "c2",
      jobs: [
        {
          ...job,
          title: "Distributed Systems Engineer",
          company: "DashCo",
          location: "Poland - Remote",
          workModes: ["remote"],
          url: "https://board.example.test/jobs/dash-1",
          applyUrl: "https://board.example.test/jobs/dash-1",
          sourceId: "board-a",
          sourceLabel: "Board A",
          sourceJobId: "dash-1",
          description: coreBody,
          facts: { fullListingRead: true, listingLocation: "Poland - Remote" },
        },
      ],
    });
    expect(store.getJob(dashId)?.fitStale).toBe(false);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("prepareListingCards silently upgrades pre-expansion v3 baselines and keeps age_retention hidden and incomplete shortlisted rows refreshable", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-card-v3-upgrade-"));
  const store = openJobStore(path.join(folder, "jobs.sqlite"));
  try {
    const badgeCard: ListingCard = {
      ...card,
      url: "https://board.example.test/jobs/badge-1",
      title: "Backend Engineer",
      text: "Backend Engineer\nAcme\nRemote\nEasy Apply\nActively Hiring",
      sourceId: "board-u",
      sourceLabel: "Board U",
      sourceJobId: "b1",
      companyHint: "Acme",
      locationHint: "Remote",
    };
    const providerCard: ListingCard = {
      ...card,
      url: "https://ats.example.test/co/jobs/prov-1",
      title: "Platform Engineer",
      text: "Platform Engineer\nCompany: Acme\nLocation: Remote",
      sourceId: "ats-u",
      sourceLabel: "ATS U",
      sourceJobId: "p1",
      companyHint: "Acme",
      locationHint: "Remote",
      listingText: "Complete platform responsibilities.",
      providerFacts: {
        company: "Acme",
        location: "Remote",
        workModes: ["remote"],
        employmentType: "Full-time",
        salaryText: null,
        postedAt: null,
        applyUrl:
          "https://ats.example.test/co/jobs/prov-1/apply?utm_source=feed",
      },
    };
    const ageHiddenCard: ListingCard = {
      ...card,
      url: "https://board.example.test/jobs/age-hidden-1",
      title: "Reposted Engineer",
      text: "Reposted Engineer\nAcme\nRemote\nFresh 2026 repost copy",
      sourceId: "board-u",
      sourceLabel: "Board U",
      sourceJobId: "a1",
    };
    const incompleteShortlistCard: ListingCard = {
      ...card,
      url: "https://board.example.test/jobs/incomplete-short-1",
      title: "Shortlisted Partial Role",
      text: "Shortlisted Partial Role\nAcme\nRemote",
      sourceId: "board-u",
      sourceLabel: "Board U",
      sourceJobId: "s1",
    };

    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        {
          ...job,
          title: badgeCard.title,
          company: "Acme",
          location: "Remote",
          url: badgeCard.url,
          applyUrl: badgeCard.url,
          sourceId: badgeCard.sourceId,
          sourceLabel: badgeCard.sourceLabel,
          sourceJobId: "b1",
          description: "Complete badge description.",
          facts: { fullListingRead: true },
        },
        {
          ...job,
          title: providerCard.title,
          company: "Acme",
          location: "Remote",
          url: providerCard.url,
          applyUrl: "https://ats.example.test/co/jobs/prov-1",
          sourceId: providerCard.sourceId,
          sourceLabel: providerCard.sourceLabel,
          sourceJobId: "p1",
          employmentType: "Full-time",
          description: "Complete platform responsibilities.",
          facts: { fullListingRead: true },
        },
        {
          ...job,
          title: ageHiddenCard.title,
          company: "Acme",
          location: "Remote",
          url: ageHiddenCard.url,
          applyUrl: ageHiddenCard.url,
          sourceId: ageHiddenCard.sourceId,
          sourceLabel: ageHiddenCard.sourceLabel,
          sourceJobId: "a1",
          description: "Older job description.",
          facts: { fullListingRead: true },
        },
        {
          ...job,
          title: incompleteShortlistCard.title,
          company: "Acme",
          location: "Remote",
          url: incompleteShortlistCard.url,
          applyUrl: null,
          sourceId: incompleteShortlistCard.sourceId,
          sourceLabel: incompleteShortlistCard.sourceLabel,
          sourceJobId: "s1",
          description: "Short stub.",
          facts: { fullListingRead: false },
        },
      ],
    });
    const [badgeId, providerId, ageHiddenId, incompleteShortId] =
      saved.added as [number, number, number, number];

    store
      .sql(
        "UPDATE jobs SET stage = 'hidden', hide_owner = 'age_retention' WHERE id = ?",
      )
      .run(ageHiddenId);
    store
      .sql("UPDATE jobs SET stage = 'shortlisted' WHERE id = ?")
      .run(incompleteShortId);

    // Seed exact pre-expansion `v3:` fingerprints (old badge regex kept "Easy Apply"
    // / "Actively Hiring"; old provider hash kept raw `applyUrl`).
    const seedPrepared = store.prepareListingCards([badgeCard, providerCard]);
    saveRead(store, seedPrepared.cards[0]!, {
      ...job,
      title: badgeCard.title,
      company: "Acme",
      location: "Remote",
      url: badgeCard.url,
      applyUrl: badgeCard.url,
      sourceId: badgeCard.sourceId,
      sourceLabel: badgeCard.sourceLabel,
      sourceJobId: "b1",
      description: "Complete badge description.",
      facts: { fullListingRead: true },
    });
    saveRead(store, seedPrepared.cards[1]!, {
      ...job,
      title: providerCard.title,
      company: "Acme",
      location: "Remote",
      url: providerCard.url,
      applyUrl: "https://ats.example.test/co/jobs/prov-1",
      sourceId: providerCard.sourceId,
      sourceLabel: providerCard.sourceLabel,
      sourceJobId: "p1",
      employmentType: "Full-time",
      description: "Complete platform responsibilities.",
      facts: { fullListingRead: true },
    });

    const hashObj = (value: unknown) =>
      `v3:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
    const legacyBadgeFp = hashObj({
      title: badgeCard.title,
      text: "Backend Engineer Acme Remote Easy Apply Actively Hiring",
      company: badgeCard.companyHint,
      location: badgeCard.locationHint,
      closed: false,
      sourceJobId: badgeCard.sourceJobId,
      listingText: undefined,
      providerFacts: undefined,
    });
    const legacyProviderFp = hashObj({
      title: providerCard.title,
      text: "Platform Engineer Company: Acme Location: Remote",
      company: providerCard.companyHint,
      location: providerCard.locationHint,
      closed: false,
      sourceJobId: providerCard.sourceJobId,
      listingText: providerCard.listingText,
      providerFacts: {
        company: "Acme",
        location: "Remote",
        workModes: ["remote"],
        employmentType: "Full-time",
        salaryText: null,
        applyUrl:
          "https://ats.example.test/co/jobs/prov-1/apply?utm_source=feed",
      },
    });
    store
      .sql("UPDATE listing_card_evidence SET fingerprint = ? WHERE job_id = ?")
      .run(legacyBadgeFp, badgeId);
    store
      .sql("UPDATE listing_card_evidence SET fingerprint = ? WHERE job_id = ?")
      .run(legacyProviderFp, providerId);

    const upgraded = store.prepareListingCards([
      badgeCard,
      providerCard,
      ageHiddenCard,
      incompleteShortlistCard,
    ]);
    // Both pre-expansion v3 rows upgraded silently with ZERO refreshUrls;
    // age_retention hidden repost and incomplete shortlisted row still refresh.
    expect(upgraded.refreshUrls).toEqual([
      ageHiddenCard.url,
      incompleteShortlistCard.url,
    ]);
    const storedBadgeFp = (
      store
        .sql("SELECT fingerprint FROM listing_card_evidence WHERE job_id = ?")
        .get(badgeId) as { fingerprint: string }
    ).fingerprint;
    const storedProviderFp = (
      store
        .sql("SELECT fingerprint FROM listing_card_evidence WHERE job_id = ?")
        .get(providerId) as { fingerprint: string }
    ).fingerprint;
    expect(storedBadgeFp).toBe(upgraded.cards[0]!.evidenceFingerprint);
    expect(storedBadgeFp).not.toBe(legacyBadgeFp);
    expect(storedProviderFp).toBe(upgraded.cards[1]!.evidenceFingerprint);
    expect(storedProviderFp).not.toBe(legacyProviderFp);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("prepareListingCards ignores inline parenthesized age ticks and matches redirected alias URLs", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-inline-age-alias-"));
  const store = openJobStore(path.join(folder, "jobs.sqlite"));
  try {
    const preRedirectUrl =
      "https://board.example.test/companies/acme/jobs/abc-senior-engineer";
    const canonicalUrl = "https://board-app.example.test/jobs/60110";
    const dayOneCard = {
      url: preRedirectUrl,
      title: "Acme (W22)",
      text: "Acme (W22)•Developer tools(1 day ago)Senior Engineer\nRemote (US)\n$180K - $200K",
      sourceId: "board-14",
      sourceLabel: "Example Startup Board",
      cardFingerprint: "fp-day-1",
    };
    const firstPrep = store.prepareListingCards([dayOneCard]);
    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        {
          title: "Senior Engineer",
          company: "Acme",
          location: "Remote (US)",
          workModes: ["remote"],
          url: canonicalUrl,
          alternateUrls: [preRedirectUrl],
          applyUrl: null,
          sourceId: "board-14",
          sourceLabel: "Example Startup Board",
          sourceJobId: "60110",
          postedAt: null,
          salaryText: "$180K - $200K",
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: "Full-time",
          summary: "Build developer tools.",
          description: "Full role description for Senior Engineer at Acme.",
          facts: { fullListingRead: true },
          listingCardEvidence: {
            url: preRedirectUrl,
            sourceId: "board-14",
            fingerprint: firstPrep.cards[0]!.evidenceFingerprint!,
          },
        },
      ],
    });
    expect(saved.added).toHaveLength(1);
    const daySixCard = {
      ...dayOneCard,
      text: "Acme (W22)•Developer tools(6 days ago)Senior Engineer\nRemote (US)\n$180K - $200K",
      cardFingerprint: "fp-day-6",
    };
    const repeat = store.prepareListingCards([daySixCard]);
    expect(repeat.refreshUrls).toEqual([]);
    expect(repeat.cards[0]!.evidenceFingerprint).toBe(
      firstPrep.cards[0]!.evidenceFingerprint,
    );
    expect(store.findKnownUrls([preRedirectUrl, canonicalUrl])).toEqual([
      preRedirectUrl,
      canonicalUrl,
    ]);
    expect(store.knownListingsByUrl([preRedirectUrl]).get(preRedirectUrl)?.id).toBe(
      saved.added[0],
    );

    // Real non-age parenthesized change (e.g. location/cohort) still triggers refresh.
    const changedCard = {
      ...daySixCard,
      text: "Acme (W22)•Developer tools(6 days ago)Senior Engineer\nRemote (EU)\n$180K - $200K",
      cardFingerprint: "fp-eu",
    };
    expect(store.prepareListingCards([changedCard]).refreshUrls).toEqual([
      preRedirectUrl,
    ]);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("prepareListingCards ignores seconds/qualifier age ticks and migrates legacy www. evidence rows without duplicates or refreshes", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-sec-www-evidence-"));
  const store = openJobStore(path.join(folder, "jobs.sqlite"));
  try {
    const postingUrl = "https://www.board.example.test/job/remote-ts-500";
    const cardSeconds: ListingCard = {
      url: postingUrl,
      title: "Senior Data Engineer",
      text: "Senior Data Engineer\nNorthwind\nLocation Europe\nFull Time\nPosted 46 seconds ago",
      sourceId: "board-http",
      sourceLabel: "Remote Board",
      cardFingerprint: "fp-500",
      companyHint: "Northwind",
      locationHint: "Europe",
    };
    const firstPrep = store.prepareListingCards([cardSeconds]);
    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        {
          ...job,
          title: "Senior Data Engineer",
          company: "Northwind",
          location: "Europe",
          url: postingUrl,
          applyUrl: "https://employer.example.test/apply/500",
          sourceId: "board-http",
          sourceLabel: "Remote Board",
          sourceJobId: "500",
          description: "Complete job description for Senior Data Engineer.",
          facts: { fullListingRead: true },
          listingCardEvidence: {
            url: postingUrl,
            sourceId: "board-http",
            fingerprint: firstPrep.cards[0]!.evidenceFingerprint!,
          },
        },
      ],
    });
    expect(saved.added).toHaveLength(1);
    const id = saved.added[0]!;

    // Age ticks from "Posted 46 seconds ago" -> "Posted 2 minutes ago" -> "Posted about 2 hours ago" -> "Posted 1 year ago"
    // must keep an identical v3 fingerprint and emit ZERO refreshUrls.
    for (const age of [
      "Posted 2 minutes ago",
      "Posted about 2 hours ago",
      "Posted 1 year ago",
      "Posted 3d",
    ]) {
      const nextCard: ListingCard = {
        ...cardSeconds,
        text: cardSeconds.text.replace("Posted 46 seconds ago", age),
      };
      const repeat = store.prepareListingCards([nextCard]);
      expect(repeat.refreshUrls).toEqual([]);
      expect(repeat.cards[0]!.evidenceFingerprint).toBe(
        firstPrep.cards[0]!.evidenceFingerprint,
      );
    }

    // Simulate a legacy DB that stored listing_card_evidence under `www.board.example.test/...`
    // before `www.` normalization.
    store
      .sql("UPDATE listing_card_evidence SET url = ? WHERE job_id = ?")
      .run("www.board.example.test/job/remote-ts-500", id);

    // Next search sees apex or www URL -> matches legacy www. row, emits ZERO refreshUrls,
    // migrates cleanly to apex URL, and removes the legacy www. duplicate!
    const migrated = store.prepareListingCards([
      {
        ...cardSeconds,
        url: "https://board.example.test/job/remote-ts-500",
        text: cardSeconds.text.replace(
          "Posted 46 seconds ago",
          "Posted 22 hours ago",
        ),
      },
    ]);
    expect(migrated.refreshUrls).toEqual([]);
    const rows = store
      .sql("SELECT url FROM listing_card_evidence WHERE job_id = ?")
      .all(id) as Array<{ url: string }>;
    expect(rows).toEqual([{ url: "board.example.test/job/remote-ts-500" }]);

    // Genuine card edit still triggers refreshUrls.
    expect(
      store.prepareListingCards([
        {
          ...cardSeconds,
          text: `${cardSeconds.text}\nMust live in Berlin`,
        },
      ]).refreshUrls,
    ).toEqual([postingUrl]);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
