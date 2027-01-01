import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { openJobStore } from "@nestor/db/job-store";
import type { FoundJob, ListingCard } from "@nestor/contracts";
import {
  createKnownUrlLookupWithDetails,
  filterUnchangedBrowserRefreshUrls,
  lookupKnownPostingsInStore,
  markBrowserExtractedCard,
  normalizeKnownUrl,
  partitionBrowserReadCards,
} from "./known-postings";

const tempDirs: string[] = [];

function openStore() {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-known-postings-"));
  tempDirs.push(dir);
  return openJobStore(path.join(dir, "job-finder.sqlite"));
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function baseJob(overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: "Senior Full-Stack Engineer",
    company: "Acme Labs",
    location: "Remote",
    workModes: ["remote"],
    url: "https://board.example.test/jobs/1001",
    applyUrl: null,
    sourceId: "board-1",
    sourceLabel: "Board One",
    sourceJobId: "1001",
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: "Full-time",
    summary: null,
    description: "Build reliable TypeScript systems.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function baseCard(overrides: Partial<ListingCard> = {}): ListingCard {
  return {
    url: "https://board.example.test/jobs/1001",
    title: "Senior Full-Stack Engineer",
    text: "Senior Full-Stack Engineer\nAcme Labs\nRemote",
    cardFingerprint: "fp-1",
    sourceId: "board-1",
    sourceLabel: "Board One",
    sourceJobId: "1001",
    companyHint: "Acme Labs",
    ...overrides,
  };
}

test("normalizeKnownUrl strips tracking params, volatile session UUIDs, and apply tail on requisition URLs while preserving legacy query IDs", () => {
  expect(
    normalizeKnownUrl(
      "https://jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000/apply?utm_source=board&sid=998bc6c9-1111-4444-8888-1234567890ab#top",
    ),
  ).toBe(
    "jobs.ats.example.test/publication/550e8400-e29b-41d4-a716-446655440000",
  );
  expect(normalizeKnownUrl("https://legacy.example.test/posting?sid=42")).toBe(
    "legacy.example.test/posting?sid=42",
  );
  expect(
    normalizeKnownUrl("https://legacy.example.test/careers/2/apply?sid=42"),
  ).toBe("legacy.example.test/careers/2?sid=42");
});

test("lookupKnownPostingsInStore resolves stages, active apps, effective send-ledger outcomes, incomplete found rows, URL/ID/company+title/cardLines matching", async () => {
  const store = openStore();
  try {
    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        baseJob({
          title: "Backend Engineer",
          company: "Alpha Ltd",
          url: "https://board.example.test/jobs/applied-1",
          sourceJobId: "7422",
        }),
        baseJob({
          title: "Platform Engineer",
          company: "Beta GmbH",
          url: "https://board.example.test/jobs/shortlisted-1",
          sourceJobId: "7423",
        }),
        baseJob({
          title: "Systems Engineer",
          company: "Gamma Inc",
          url: "https://board.example.test/jobs/resume-1",
          sourceJobId: "7424",
        }),
        baseJob({
          title: "Support Engineer",
          company: "Delta Co",
          url: "https://board.example.test/jobs/hidden-1",
          sourceJobId: "7425",
        }),
        baseJob({
          title: "Ledger Sent Role",
          company: "Epsilon LLC",
          url: "https://board.example.test/jobs/ledger-sent",
          sourceJobId: "7426",
        }),
        baseJob({
          title: "Ledger Revised Away Role",
          company: "Zeta Labs",
          url: "https://board.example.test/jobs/ledger-revised",
          sourceJobId: "7427",
        }),
        baseJob({
          title: "Incomplete Found Role",
          company: "Eta Tech",
          url: "https://board.example.test/jobs/incomplete-1",
          sourceJobId: "7428",
          facts: { fullListingRead: false },
        }),
      ],
    });
    const [
      appliedId,
      shortlistedId,
      resumeId,
      hiddenId,
      ledgerSentId,
      ledgerRevisedId,
    ] = saved.added as [number, number, number, number, number, number, number];

    store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(appliedId);
    store
      .sql(
        `INSERT INTO applications(job_id, mode, state, queued_at, updated_at)
         VALUES (?, 'confirm_before_submit', 'ready', 1000, 1000)`,
      )
      .run(shortlistedId);
    store.sql("UPDATE jobs SET stage = 'resume' WHERE id = ?").run(resumeId);
    store.sql("UPDATE jobs SET stage = 'hidden' WHERE id = ?").run(hiddenId);

    // Effective submitted send-ledger outcome (locks even if jobs.stage is still 'found').
    store
      .sql("INSERT INTO send_outcomes(id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out-sub-1",
        String(ledgerSentId),
        JSON.stringify({
          id: "out-sub-1",
          jobId: String(ledgerSentId),
          outcome: "submitted",
          idempotencyKey: "idem-1",
          attemptedAt: "2026-12-09T10:00:00.000Z",
        }),
      );

    // Submitted outcome later revised to not_submitted via send_keys pointer -> stays saved/unlocked.
    store
      .sql("INSERT INTO send_outcomes(id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out-rev-1",
        String(ledgerRevisedId),
        JSON.stringify({
          id: "out-rev-1",
          jobId: String(ledgerRevisedId),
          outcome: "submitted",
          idempotencyKey: "idem-rev",
          preflightId: "pf-rev",
          attemptedAt: "2026-12-09T09:00:00.000Z",
        }),
      );
    store
      .sql("INSERT INTO send_outcomes(id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out-rev-2",
        String(ledgerRevisedId),
        JSON.stringify({
          id: "out-rev-2",
          jobId: String(ledgerRevisedId),
          outcome: "not_submitted",
          idempotencyKey: "idem-rev",
          preflightId: "pf-rev",
          verifiedAt: "2026-12-09T09:05:00.000Z",
        }),
      );
    store
      .sql(
        "INSERT INTO send_keys(id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        "key-rev",
        "idem-rev",
        "pf-rev",
        JSON.stringify({
          outcomeId: "out-rev-2",
          outcome: "not_submitted",
        }),
      );

    const matches = lookupKnownPostingsInStore(store, [
      // 0: URL with tracking param
      { url: "https://board.example.test/jobs/applied-1?utm_source=feed" },
      // 1: sourceJobId with legal-form variation
      {
        sourceId: "board-1",
        sourceJobId: "7423",
        company: "Beta",
      },
      // 2: explicit (company, title)
      { company: "Gamma", title: "Systems Engineer" },
      // 3: source-scoped cardLines (multi-employer board requires title + employer)
      {
        sourceId: "board-1",
        cardLines: ["Support Engineer", "Delta • Remote"],
      },
      // 4: cardLines with wrong employer must NOT match on multi-employer board
      {
        sourceId: "board-1",
        cardLines: ["Support Engineer", "Unrelated Corp • Remote"],
      },
      // 5: effective submitted ledger outcome
      { url: "https://board.example.test/jobs/ledger-sent" },
      // 6: revised-away ledger outcome
      { url: "https://board.example.test/jobs/ledger-revised" },
      // 7: incomplete found row
      { url: "https://board.example.test/jobs/incomplete-1" },
    ]);

    expect(matches.get(0)).toEqual({
      status: "applied",
      locked: true,
      matchedBy: "url",
      complete: true,
    });
    expect(matches.get(1)).toEqual({
      status: "shortlisted",
      locked: true,
      matchedBy: "source_job_id",
      complete: true,
    });
    expect(matches.get(2)).toEqual({
      status: "resume",
      locked: true,
      matchedBy: "company_title",
      complete: true,
    });
    expect(matches.get(3)).toEqual({
      status: "hidden",
      locked: true,
      matchedBy: "company_title",
      complete: true,
    });
    expect(matches.has(4)).toBe(false);
    expect(matches.get(5)).toEqual({
      status: "applied",
      locked: true,
      matchedBy: "url",
      complete: true,
    });
    expect(matches.get(6)).toEqual({
      status: "saved",
      locked: false,
      matchedBy: "url",
      complete: true,
    });
    expect(matches.get(7)).toEqual({
      status: "saved",
      locked: false,
      matchedBy: "url",
      complete: false,
    });

    // Wrapped lookup returns only locked DB rows + collectedUrls from its plain
    // URL callback (leaving unapplied `found` rows intact for closure/edit checks)
    // while `.lookupKnownPostings` surfaces every DB status.
    const wrapped = createKnownUrlLookupWithDetails({
      collectedUrls: (urls) =>
        urls.filter((u) => u === "https://board.example.test/jobs/in-queue"),
      lookupKnownPostings: (queries) =>
        Promise.resolve(lookupKnownPostingsInStore(store, queries)),
      sourceId: "board-1",
    })!;
    expect(
      await wrapped([
        "https://board.example.test/jobs/applied-1",
        "https://board.example.test/jobs/ledger-revised",
        "https://board.example.test/jobs/incomplete-1",
        "https://board.example.test/jobs/in-queue",
        "https://board.example.test/jobs/brand-new",
      ]),
    ).toEqual([
      "https://board.example.test/jobs/in-queue",
      "https://board.example.test/jobs/applied-1",
    ]);
  } finally {
    store.close();
  }
});

test("lookupKnownPostingsInStore matches db send-ledger rowOrder tie-break, rejects single-employer cardLines false positives, and keeps age_retention hidden + incomplete shortlisted unlocked", () => {
  const store = openStore();
  try {
    const saved = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        baseJob({
          title: "Product Designer",
          company: "Acme Labs",
          url: "https://single-saved-board.example.test/jobs/1",
          sourceId: "agg-single",
          sourceLabel: "Agg Single",
          sourceJobId: "1",
        }),
        baseJob({
          title: "Tie Break Role",
          company: "TieCo",
          url: "https://board.example.test/jobs/tie-1",
          sourceJobId: "tie-1",
        }),
        baseJob({
          title: "Age Hidden Role",
          company: "AgeCo",
          url: "https://board.example.test/jobs/age-1",
          sourceJobId: "age-1",
        }),
        baseJob({
          title: "Incomplete Shortlisted Role",
          company: "ShortCo",
          url: "https://board.example.test/jobs/short-inc-1",
          sourceJobId: "short-inc-1",
          facts: { fullListingRead: false },
        }),
      ],
    });
    const [singleId, tieId, ageHiddenId, incShortId] = saved.added as [
      number,
      number,
      number,
      number,
    ];
    store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(singleId);
    store
      .sql(
        "UPDATE jobs SET stage = 'hidden', hide_owner = 'age_retention' WHERE id = ?",
      )
      .run(ageHiddenId);
    store
      .sql("UPDATE jobs SET stage = 'shortlisted' WHERE id = ?")
      .run(incShortId);

    // Row 1: submitted WITH timestamp; Row 2: not_submitted WITHOUT timestamp.
    // Matches `sent-postings.ts` selector: higher rowid wins -> not submitted!
    store
      .sql("INSERT INTO send_outcomes(id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out-tie-1",
        String(tieId),
        JSON.stringify({
          id: "out-tie-1",
          jobId: String(tieId),
          outcome: "submitted",
          idempotencyKey: "idem-tie",
          attemptedAt: "2026-12-09T10:00:00.000Z",
        }),
      );
    store
      .sql("INSERT INTO send_outcomes(id, job_id, value) VALUES (?, ?, ?)")
      .run(
        "out-tie-2",
        String(tieId),
        JSON.stringify({
          id: "out-tie-2",
          jobId: String(tieId),
          outcome: "not_submitted",
          idempotencyKey: "idem-tie",
        }),
      );

    const matches = lookupKnownPostingsInStore(store, [
      // Even though agg-single currently has only 1 saved employer (Acme),
      // a Globex card with the same title must NOT match!
      {
        sourceId: "agg-single",
        cardLines: ["Product Designer", "Globex • Remote"],
      },
      { url: "https://board.example.test/jobs/tie-1" },
      { url: "https://board.example.test/jobs/age-1" },
      { url: "https://board.example.test/jobs/short-inc-1" },
    ]);

    expect(matches.has(0)).toBe(false);
    expect(matches.get(1)).toEqual({
      status: "saved",
      locked: false,
      matchedBy: "url",
      complete: true,
    });
    expect(matches.get(2)).toEqual({
      status: "hidden",
      locked: false,
      matchedBy: "url",
      complete: true,
    });
    expect(matches.get(3)).toEqual({
      status: "shortlisted",
      locked: false,
      matchedBy: "url",
      complete: false,
    });
  } finally {
    store.close();
  }
});

test("a locked role does not suppress a different role using its application form", () => {
  const store = openStore();
  try {
    const form = "https://forms.test/f/xy42";
    const job = baseJob({ applyUrl: form });
    const { added } = store.saveFoundJobs({ searchId: "prior", jobs: [job] });
    store.setStage(added, "applied");
    const card = baseCard({
      title: "Designer",
      url: "https://board.example.test/jobs/1002",
      sourceJobId: "1002",
      providerFacts: job,
    });
    expect(partitionBrowserReadCards(store, [card, baseCard()])).toMatchObject({
      read: [card],
      skipped: [{ jobId: added[0], card: baseCard() }],
    });
  } finally {
    store.close();
  }
});

test("partitionBrowserReadCards skips locked jobs and unchanged v3 complete found rows while keeping closed, incomplete, and changed found cards", () => {
  const store = openStore();
  try {
    const unchangedCard = baseCard({
      url: "https://board.example.test/jobs/unchanged",
      title: "Unchanged Role",
      text: "Unchanged Role\nAcme Labs\nRemote",
      sourceJobId: "u1",
    });
    const changedCard = baseCard({
      url: "https://board.example.test/jobs/changed",
      title: "Changed Role",
      text: "Changed Role\nAcme Labs\nRemote",
      sourceJobId: "c1",
    });
    const preparedInitial = store.prepareListingCards([
      unchangedCard,
      changedCard,
    ]);
    const unchangedFp = preparedInitial.cards[0]!.evidenceFingerprint!;
    const changedFp = preparedInitial.cards[1]!.evidenceFingerprint!;

    const saved = store.saveFoundJobs({
      searchId: "prior",
      jobs: [
        baseJob({
          title: "Applied Role",
          url: "https://board.example.test/jobs/applied",
          sourceJobId: "a1",
        }),
        baseJob({
          title: "Unchanged Role",
          url: unchangedCard.url,
          applyUrl: unchangedCard.url,
          sourceJobId: "u1",
          listingCardEvidence: {
            url: unchangedCard.url,
            sourceId: unchangedCard.sourceId,
            fingerprint: unchangedFp,
          },
        }),
        baseJob({
          title: "Changed Role",
          url: changedCard.url,
          applyUrl: changedCard.url,
          sourceJobId: "c1",
          listingCardEvidence: {
            url: changedCard.url,
            sourceId: changedCard.sourceId,
            fingerprint: changedFp,
          },
        }),
        baseJob({
          title: "Incomplete Role",
          url: "https://board.example.test/jobs/incomplete",
          sourceJobId: "i1",
          facts: { fullListingRead: false },
        }),
      ],
    });
    const [appliedId] = saved.added as [number, number, number, number];
    store.sql("UPDATE jobs SET stage = 'applied' WHERE id = ?").run(appliedId);

    const closedAppliedCard = baseCard({
      url: "https://board.example.test/jobs/applied",
      title: "Applied Role",
      sourceJobId: "a1",
      closed: true,
    });
    const liveAppliedCard = baseCard({
      url: "https://board.example.test/jobs/applied",
      title: "Applied Role",
      text: "New LLM summary for applied card",
      sourceJobId: "a1",
    });
    const editedFoundCard = baseCard({
      url: changedCard.url,
      title: "Changed Role",
      text: "Changed Role\nAcme Labs\nNew salary $200k",
      sourceJobId: "c1",
    });
    const incompleteCard = baseCard({
      url: "https://board.example.test/jobs/incomplete",
      title: "Incomplete Role",
      sourceJobId: "i1",
    });
    const brandNewCard = baseCard({
      url: "https://board.example.test/jobs/brand-new",
      title: "Brand New Role",
      sourceJobId: "n1",
    });

    const { read, skipped } = partitionBrowserReadCards(store, [
      liveAppliedCard,
      unchangedCard,
      editedFoundCard,
      incompleteCard,
      brandNewCard,
      closedAppliedCard,
    ]);

    expect(skipped.map((item) => [item.card.url, item.reason])).toEqual([
      [liveAppliedCard.url, "locked_stage_or_application"],
      [unchangedCard.url, "unchanged_v3_evidence"],
    ]);
    expect(read.map((card) => [card.url, Boolean(card.closed)])).toEqual([
      [editedFoundCard.url, false],
      [incompleteCard.url, false],
      [brandNewCard.url, false],
      [closedAppliedCard.url, true],
    ]);
  } finally {
    store.close();
  }
});

test("filterUnchangedBrowserRefreshUrls and partitionBrowserReadCards skip LLM-paraphrased complete browser cards while refreshing title, location, newly disclosed pay, incomplete, closed, and deterministic cards", () => {
  const store = openStore();
  try {
    const saved = store.saveFoundJobs({
      searchId: "prior",
      jobs: [
        baseJob({
          title: "Senior Full-Stack Engineer",
          company: "Acme Labs",
          location: "Remote (Europe)",
          url: "https://board.example.test/jobs/browser-same",
          sourceJobId: "b-same",
          salaryText: null,
        }),
        baseJob({
          title: "Platform Engineer",
          company: "Acme Labs",
          location: "Remote (US Only)",
          url: "https://board.example.test/jobs/browser-loc-changed",
          sourceJobId: "b-loc",
          salaryText: "$140k - $180k",
        }),
        baseJob({
          title: "Backend Engineer",
          company: "Acme Labs",
          location: "Remote",
          url: "https://board.example.test/jobs/browser-new-pay",
          sourceJobId: "b-pay",
          salaryText: null,
        }),
        baseJob({
          title: "Staff Engineer",
          company: "Acme Labs",
          location: "Remote",
          url: "https://board.example.test/jobs/browser-incomplete",
          sourceJobId: "b-inc",
          facts: { fullListingRead: false },
        }),
      ],
    });
    expect(saved.added).toHaveLength(4);

    // Paraphrased LLM card with startup funding ("$15M Series A") — NOT salary — must still be skipped!
    const paraphrasedSame = markBrowserExtractedCard(
      baseCard({
        url: "https://board.example.test/jobs/browser-same",
        title: "Senior Full-Stack Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote, Europe",
        text: "Senior Full-Stack Engineer\nAcme Labs\nRemote, Europe\nRaised $15M Series A. Building TypeScript web products.",
        sourceJobId: "b-same",
      }),
    );
    // Survives shallow spread as performed by prepareListingCards / pipeline.accept.
    const spreadParaphrasedSame = { ...paraphrasedSame };

    const locationChanged = markBrowserExtractedCard(
      baseCard({
        url: "https://board.example.test/jobs/browser-loc-changed",
        title: "Platform Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote Europe",
        text: "Platform Engineer\nAcme Labs\nRemote Europe",
        sourceJobId: "b-loc",
      }),
    );
    const newlyDisclosedPay = markBrowserExtractedCard(
      baseCard({
        url: "https://board.example.test/jobs/browser-new-pay",
        title: "Backend Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote",
        text: "Backend Engineer\nAcme Labs\nRemote\n$150k - $190k + equity",
        sourceJobId: "b-pay",
      }),
    );
    const incompleteBrowser = markBrowserExtractedCard(
      baseCard({
        url: "https://board.example.test/jobs/browser-incomplete",
        title: "Staff Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote",
        text: "Staff Engineer\nAcme Labs\nRemote\nDifferent LLM blurb",
        sourceJobId: "b-inc",
      }),
    );
    const closedBrowser = markBrowserExtractedCard(
      baseCard({
        url: "https://board.example.test/jobs/browser-same",
        title: "Senior Full-Stack Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote, Europe",
        closed: true,
        sourceJobId: "b-same",
      }),
    );

    const allCards = [
      spreadParaphrasedSame,
      locationChanged,
      newlyDisclosedPay,
      incompleteBrowser,
    ];
    const filteredRefresh = filterUnchangedBrowserRefreshUrls(
      store,
      allCards,
      allCards.map((c) => c.url),
    );
    expect(filteredRefresh).toEqual([
      locationChanged.url,
      newlyDisclosedPay.url,
      incompleteBrowser.url,
    ]);

    const { read, skipped } = partitionBrowserReadCards(store, [
      ...allCards,
      closedBrowser,
    ]);
    expect(skipped.map((item) => [item.card.url, item.reason])).toEqual([
      [spreadParaphrasedSame.url, "unchanged_browser_card"],
    ]);
    expect(read.map((card) => [card.url, Boolean(card.closed)])).toEqual([
      [locationChanged.url, false],
      [newlyDisclosedPay.url, false],
      [incompleteBrowser.url, false],
      [closedBrowser.url, true],
    ]);
  } finally {
    store.close();
  }
});

test("lookupKnownPostingsInStore and partitionBrowserReadCards resolve redirected alias URLs", () => {
  const store = openStore();
  try {
    const preRedirectUrl =
      "https://directory.example.test/companies/acme/jobs/slug-42";
    const canonicalUrl = "https://board.example.test/jobs/60110";
    store.saveFoundJobs({
      searchId: "s-alias",
      jobs: [
        {
          title: "Senior Full-Stack Engineer",
          company: "Acme Labs",
          location: "Remote, Europe",
          workModes: ["remote"],
          url: canonicalUrl,
          alternateUrls: [preRedirectUrl],
          applyUrl: null,
          sourceId: "src-14",
          sourceLabel: "Directory",
          sourceJobId: "60110",
          postedAt: null,
          salaryText: "$180K - $200K",
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: "Full-time",
          summary: "Full-stack engineering role.",
          description: "Complete job description for Senior Full-Stack Engineer.",
          facts: { fullListingRead: true },
        },
      ],
    });

    const matches = lookupKnownPostingsInStore(store, [
      { url: preRedirectUrl, sourceId: "src-14" },
    ]);
    expect(matches.get(0)).toMatchObject({
      status: "saved",
      matchedBy: "url",
      complete: true,
    });

    const card = markBrowserExtractedCard(
      baseCard({
        url: preRedirectUrl,
        title: "Senior Full-Stack Engineer",
        companyHint: "Acme Labs",
        locationHint: "Remote, Europe",
        sourceId: "src-14",
      }),
    );
    const { read, skipped } = partitionBrowserReadCards(store, [card]);
    expect(read).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toBe("unchanged_browser_card");
  } finally {
    store.close();
  }
});

test("markBrowserExtractedCard survives JSON queue round-trip, matches equivalent locations/titles, handles www. and postingNumberState, and still refreshes genuine edits", () => {
  const store = openStore();
  try {
    expect(normalizeKnownUrl("https://www.board.example.test/jobs/123")).toBe(
      "board.example.test/jobs/123",
    );

    const matchingCases: Array<{
      id: string;
      storedTitle?: string;
      storedCompany?: string;
      storedLocation: string;
      storedWorkModes?: FoundJob["workModes"];
      cardTitle?: string;
      cardLocation: string;
      cardUrl?: string;
      storedUrl?: string;
    }> = [
      {
        id: "iso-gb",
        storedLocation: "London, United Kingdom",
        cardLocation: "London, GB",
      },
      {
        id: "iso-na",
        storedLocation: "Windhoek, Namibia",
        cardLocation: "Windhoek, NA",
      },
      {
        id: "iso-zm",
        storedLocation: "Lusaka, Zambia",
        cardLocation: "Lusaka, ZM",
      },
      {
        id: "iso-za-gp",
        storedLocation: "Johannesburg, Gauteng, South Africa",
        cardLocation: "Johannesburg, GP, ZA",
      },
      {
        id: "iso-za-wc",
        storedLocation: "Cape Town, Western Cape, South Africa",
        cardLocation: "Cape Town, WC, ZA",
      },
      {
        id: "region-paris",
        storedLocation: "Paris, Île-de-France, France",
        cardLocation: "Paris, France",
      },
      {
        id: "region-london",
        storedLocation: "London, England, United Kingdom",
        cardLocation: "London, United Kingdom",
      },
      {
        id: "region-munich",
        storedLocation: "Munich, Bavaria, Germany",
        cardLocation: "Munich, Germany",
      },
      {
        id: "region-barcelona",
        storedLocation: "Barcelona, Catalonia, Spain",
        cardLocation: "Barcelona, Spain",
      },
      {
        id: "abbr-ct",
        storedLocation: "Barcelona, Catalonia, Spain",
        cardLocation: "Barcelona, CT, Spain",
      },
      {
        id: "abbr-ca",
        storedLocation: "San Francisco, California, United States",
        cardLocation: "San Francisco, CA, United States",
      },
      {
        id: "abbr-ka",
        storedLocation: "Bengaluru, Karnataka, India",
        cardLocation: "Bengaluru, KA, India",
      },
      {
        id: "abbr-nsw",
        storedLocation: "Sydney, New South Wales, Australia",
        cardLocation: "Sydney, NSW, Australia",
      },
      {
        id: "diacritic-vc",
        storedLocation: "Valencia, Valencian Community, Spain",
        cardLocation: "València, VC, Spain",
      },
      {
        id: "abbr-md",
        storedLocation: "Madrid, Community of Madrid, Spain",
        cardLocation: "Madrid, MD, Spain",
      },
      {
        id: "unstated-card-loc",
        storedLocation: "Berlin, Germany",
        cardLocation: "Location not stated",
      },
      {
        id: "workmode-everywhere",
        storedLocation: "Remote",
        cardLocation: "Remote only • Everywhere",
      },
      {
        id: "workmode-inoffice",
        storedLocation: "London, England, United Kingdom",
        storedWorkModes: ["onsite"],
        cardLocation: "In office • London",
      },
      {
        id: "workmode-more",
        storedLocation: "London, England, United Kingdom; Berlin, Germany",
        cardLocation: "London, GB • +1 more location",
      },
      {
        id: "workmode-dup-remote",
        storedLocation: "Remote",
        cardLocation: "Remote / Remote",
      },
      {
        id: "reordered-multi",
        storedLocation: "London, United Kingdom; New York, United States",
        cardLocation: "New York, US • London, GB",
      },
      {
        id: "city-added-to-region",
        storedLocation: "England, United Kingdom",
        cardLocation: "London, England, United Kingdom",
      },
      {
        id: "title-at-company",
        storedTitle: "Game Engineer",
        storedCompany: "Spawn",
        storedLocation: "Remote",
        cardTitle: "Game Engineer at Spawn",
        cardLocation: "Remote only • Everywhere",
      },
      {
        id: "www-vs-apex",
        storedUrl: "https://board.example.test/jobs/www-match",
        cardUrl: "https://www.board.example.test/jobs/www-match",
        storedLocation: "London, United Kingdom",
        cardLocation: "London, GB",
      },
    ];

    const changedCases: Array<{
      id: string;
      storedTitle?: string;
      storedCompany?: string;
      storedLocation: string;
      cardTitle?: string;
      cardLocation: string;
    }> = [
      {
        id: "diff-country",
        storedLocation: "United States",
        cardLocation: "Germany",
      },
      {
        id: "diff-city-country",
        storedLocation: "London, UK",
        cardLocation: "New York, US",
      },
      {
        id: "added-new-country",
        storedLocation: "Berlin, Germany",
        cardLocation: "Berlin, Germany • Toronto, Canada",
      },
      {
        id: "diff-us-state",
        storedLocation: "Portland, Maine, United States",
        cardLocation: "Portland, OR, United States",
      },
      {
        id: "removed-country-restriction",
        storedLocation: "Remote (US Only)",
        cardLocation: "Remote only • Everywhere",
      },
      {
        id: "added-country-restriction",
        storedLocation: "Remote",
        cardLocation: "Remote (US Only)",
      },
      {
        id: "diff-company-in-title",
        storedTitle: "Game Engineer",
        storedCompany: "Spawn",
        storedLocation: "Remote",
        cardTitle: "Game Engineer at OtherCo",
        cardLocation: "Remote",
      },
    ];

    const allStoredJobs: FoundJob[] = [
      ...matchingCases.map((entry) =>
        baseJob({
          title: entry.storedTitle ?? `Engineer ${entry.id}`,
          company: entry.storedCompany ?? "Acme Labs",
          location: entry.storedLocation,
          ...(entry.storedWorkModes ? { workModes: entry.storedWorkModes } : {}),
          url: entry.storedUrl ?? `https://board.example.test/jobs/${entry.id}`,
          sourceJobId: entry.id,
        }),
      ),
      ...changedCases.map((entry) =>
        baseJob({
          title: entry.storedTitle ?? `Engineer ${entry.id}`,
          company: entry.storedCompany ?? "Acme Labs",
          location: entry.storedLocation,
          url: `https://board.example.test/jobs/${entry.id}`,
          sourceJobId: entry.id,
        }),
      ),
      // Posting-number match under an updated slug with unchanged title/location.
      baseJob({
        title: "Staff Engineer",
        company: "Capmo",
        location: "Berlin, Germany",
        url: "https://board.example.test/jobs/8812345-staff-engineer-old",
        sourceJobId: "8812345",
      }),
    ];

    const saved = store.saveFoundJobs({ searchId: "s-eq", jobs: allStoredJobs });
    expect(saved.added).toHaveLength(allStoredJobs.length);

    // Simulate durable SQLite `search_listing_queue` JSON round-trip!
    const roundTrip = (card: ListingCard): ListingCard =>
      JSON.parse(JSON.stringify(markBrowserExtractedCard(card))) as ListingCard;

    const matchCards = matchingCases.map((entry) =>
      roundTrip(
        baseCard({
          url: entry.cardUrl ?? `https://board.example.test/jobs/${entry.id}`,
          title: entry.cardTitle ?? `Engineer ${entry.id}`,
          companyHint: entry.storedCompany ?? "Acme Labs",
          locationHint: entry.cardLocation,
          text: `${entry.cardTitle ?? `Engineer ${entry.id}`}\n${entry.storedCompany ?? "Acme Labs"}\n${entry.cardLocation}\nParaphrased summary`,
          sourceJobId: entry.id,
        }),
      ),
    );
    const postingNumberCardBase = baseCard({
      url: "https://board.example.test/jobs/8812345-staff-engineer-new-slug",
      title: "Staff Engineer",
      companyHint: "Capmo",
      locationHint: "Berlin, DE",
      text: "Staff Engineer\nCapmo\nBerlin, DE\nParaphrased blurb",
    });
    delete postingNumberCardBase.sourceJobId;
    const postingNumberCard = roundTrip(postingNumberCardBase);
    const changedCards = changedCases.map((entry) =>
      roundTrip(
        baseCard({
          url: `https://board.example.test/jobs/${entry.id}`,
          title: entry.cardTitle ?? `Engineer ${entry.id}`,
          companyHint: entry.storedCompany ?? "Acme Labs",
          locationHint: entry.cardLocation,
          text: `${entry.cardTitle ?? `Engineer ${entry.id}`}\n${entry.storedCompany ?? "Acme Labs"}\n${entry.cardLocation}`,
          sourceJobId: entry.id,
        }),
      ),
    );

    const allCards = [...matchCards, postingNumberCard, ...changedCards];
    const filtered = filterUnchangedBrowserRefreshUrls(
      store,
      allCards,
      allCards.map((c) => c.url),
    );
    expect(filtered).toEqual(changedCards.map((c) => c.url));

    const partitioned = partitionBrowserReadCards(store, allCards);
    expect(partitioned.read.map((c) => c.url)).toEqual(
      changedCards.map((c) => c.url),
    );
    expect(partitioned.skipped).toHaveLength(matchCards.length + 1);
    expect(
      partitioned.skipped.every(
        (item) => item.reason === "unchanged_browser_card",
      ),
    ).toBe(true);
  } finally {
    store.close();
  }
});

test("repeat browser cards refresh when work mode or stated salary changed, and still skip identical repeats", () => {
  const store = openStore();
  try {
    const cases: Array<{
      id: string;
      location: string;
      workModes: FoundJob["workModes"];
      salaryText?: string;
      cardLocation: string;
      cardPay?: string;
      changed: boolean;
    }> = [
      // Work mode changed.
      { id: "onsite-to-remote", location: "London, UK (Onsite)", workModes: ["onsite"], cardLocation: "London, UK (Remote)", changed: true },
      { id: "place-to-remote", location: "London, UK", workModes: ["onsite"], cardLocation: "London, UK (Remote)", changed: true },
      { id: "unknown-mode-to-remote", location: "London, UK", workModes: [], cardLocation: "London, UK (Remote)", changed: true },
      { id: "remote-to-onsite", location: "London, UK (Remote)", workModes: ["remote"], cardLocation: "London, UK (Onsite)", changed: true },
      { id: "remote-to-in-office", location: "London, UK", workModes: ["remote"], cardLocation: "In office • London", changed: true },
      { id: "remote-to-hybrid", location: "London, UK (Remote)", workModes: ["remote"], cardLocation: "Hybrid - London, UK", changed: true },
      { id: "hybrid-to-remote", location: "Berlin, Germany (Hybrid)", workModes: ["hybrid"], cardLocation: "Berlin, Germany (Remote)", changed: true },
      // Stated salary changed.
      { id: "eur-60-to-90", location: "Remote", workModes: ["remote"], salaryText: "€60,000", cardLocation: "Remote", cardPay: "€90,000 per year", changed: true },
      { id: "usd-80k-to-120k", location: "Remote", workModes: ["remote"], salaryText: "$80k", cardLocation: "Remote", cardPay: "$120k", changed: true },
      { id: "usd-to-eur", location: "Remote", workModes: ["remote"], salaryText: "€50,000", cardLocation: "Remote", cardPay: "$50,000", changed: true },
      { id: "range-widened", location: "Remote", workModes: ["remote"], salaryText: "$80k - $100k", cardLocation: "Remote", cardPay: "$80k - $120k", changed: true },
      { id: "figure-replaces-vague-pay", location: "Remote", workModes: ["remote"], salaryText: "Competitive", cardLocation: "Remote", cardPay: "$140k - $160k", changed: true },
      // Identical repeats keep the dedup skip.
      { id: "same-remote", location: "London, UK (Remote)", workModes: ["remote"], cardLocation: "London, UK (Remote)", changed: false },
      { id: "same-remote-from-saved-mode", location: "London, UK", workModes: ["remote"], cardLocation: "Remote • London, UK", changed: false },
      { id: "same-hybrid", location: "Berlin, Germany", workModes: ["hybrid"], cardLocation: "Hybrid • Berlin, Germany", changed: false },
      { id: "same-in-office", location: "London, UK", workModes: ["onsite"], cardLocation: "In office • London", changed: false },
      { id: "same-in-office-place-only", location: "London, UK", workModes: [], cardLocation: "In office • London", changed: false },
      { id: "same-eur-range", location: "Remote", workModes: ["remote"], salaryText: "€60,000 - €70,000", cardLocation: "Remote", cardPay: "€60.000 – €70.000 per year", changed: false },
      { id: "same-usd-k-range", location: "Remote", workModes: ["remote"], salaryText: "$150,000 - $190,000 per year", cardLocation: "Remote", cardPay: "$150K–$190K/yr + equity", changed: false },
      { id: "same-usd-code", location: "Remote", workModes: ["remote"], salaryText: "150,000 - 190,000 USD", cardLocation: "Remote", cardPay: "Raised $15M Series A. $150k - $190k", changed: false },
    ];
    const saved = store.saveFoundJobs({
      searchId: "s-mode-pay",
      jobs: cases.map((entry) =>
        baseJob({
          title: `Engineer ${entry.id}`,
          location: entry.location,
          workModes: entry.workModes,
          salaryText: entry.salaryText ?? null,
          url: `https://board.example.test/jobs/${entry.id}`,
          sourceJobId: entry.id,
        }),
      ),
    });
    expect(saved.added).toHaveLength(cases.length);

    const cards = cases.map((entry) =>
      markBrowserExtractedCard(
        baseCard({
          url: `https://board.example.test/jobs/${entry.id}`,
          title: `Engineer ${entry.id}`,
          locationHint: entry.cardLocation,
          text: [
            `Engineer ${entry.id}`,
            "Acme Labs",
            entry.cardLocation,
            ...(entry.cardPay ? [entry.cardPay] : []),
            "Paraphrased summary",
          ].join("\n"),
          sourceJobId: entry.id,
        }),
      ),
    );
    const changedUrls = cards
      .filter((_, index) => cases[index]!.changed)
      .map((card) => card.url);

    expect(
      filterUnchangedBrowserRefreshUrls(
        store,
        cards,
        cards.map((card) => card.url),
      ),
    ).toEqual(changedUrls);
    const { read, skipped } = partitionBrowserReadCards(store, cards);
    expect(read.map((card) => card.url)).toEqual(changedUrls);
    expect(skipped.map((item) => item.reason)).toEqual(
      cases.filter((entry) => !entry.changed).map(() => "unchanged_browser_card"),
    );
  } finally {
    store.close();
  }
});

test("a changed card with stored v3 evidence is read, not skipped by the browser-card match", () => {
  const store = openStore();
  try {
    const url = "https://board.example.test/jobs/v3-changed";
    const original = markBrowserExtractedCard(
      baseCard({
        url,
        title: "Data Engineer",
        locationHint: "London, UK (Onsite)",
        text: "Data Engineer\nAcme Labs\nLondon, UK (Onsite)\n€60,000 per year",
        sourceJobId: "v3-changed",
      }),
    );
    const fingerprint =
      store.prepareListingCards([original]).cards[0]!.evidenceFingerprint!;
    store.saveFoundJobs({
      searchId: "s-v3",
      jobs: [
        baseJob({
          title: "Data Engineer",
          location: "London, UK (Onsite)",
          workModes: ["onsite"],
          salaryText: "€60,000 per year",
          url,
          applyUrl: url,
          sourceJobId: "v3-changed",
          listingCardEvidence: { url, sourceId: original.sourceId, fingerprint },
        }),
      ],
    });

    expect(partitionBrowserReadCards(store, [original]).skipped).toEqual([
      expect.objectContaining({ reason: "unchanged_v3_evidence" }),
    ]);

    const nowRemote = markBrowserExtractedCard(
      baseCard({
        url,
        title: "Data Engineer",
        locationHint: "London, UK (Remote)",
        text: "Data Engineer\nAcme Labs\nLondon, UK (Remote)\n€60,000 per year",
        sourceJobId: "v3-changed",
      }),
    );
    const higherPay = markBrowserExtractedCard(
      baseCard({
        url,
        title: "Data Engineer",
        locationHint: "London, UK (Onsite)",
        text: "Data Engineer\nAcme Labs\nLondon, UK (Onsite)\n€90,000 per year",
        sourceJobId: "v3-changed",
      }),
    );
    const reworded = markBrowserExtractedCard(
      baseCard({
        url,
        title: "Data Engineer",
        locationHint: "London, UK (Onsite)",
        text: "Data Engineer\nAcme Labs\nLondon, UK (Onsite)\n€60,000 per year\nA reworded summary",
        sourceJobId: "v3-changed",
      }),
    );
    for (const changed of [nowRemote, higherPay]) {
      const result = partitionBrowserReadCards(store, [changed]);
      expect(result.skipped).toEqual([]);
      expect(result.read).toEqual([changed]);
    }
    expect(partitionBrowserReadCards(store, [reworded]).skipped).toEqual([
      expect.objectContaining({ reason: "unchanged_browser_card" }),
    ]);
  } finally {
    store.close();
  }
});

test("repeat browser cards refresh on ISO-code salary changes and card-text-only work-mode changes while skipping identical repeats", () => {
  const store = openStore();
  try {
    const cases: Array<{
      id: string;
      company?: string;
      location: string;
      workModes: FoundJob["workModes"];
      salaryText?: string | null;
      cardLocation?: string;
      cardBody: string;
      changed: boolean;
    }> = [
      // ISO currency codes (previously bypassed by symbol-only regex gate).
      {
        id: "iso-eur-changed",
        location: "Remote",
        workModes: ["remote"],
        salaryText: "EUR 60,000",
        cardLocation: "Remote",
        cardBody: "EUR 90,000",
        changed: true,
      },
      {
        id: "iso-chf-changed",
        location: "Zurich, Switzerland",
        workModes: ["hybrid"],
        salaryText: "CHF 120,000",
        cardLocation: "Zurich, Switzerland",
        cardBody: "CHF 150,000",
        changed: true,
      },
      {
        id: "iso-trailing-usd-changed",
        location: "Remote",
        workModes: ["remote"],
        salaryText: "120,000 USD",
        cardLocation: "Remote",
        cardBody: "140,000 USD",
        changed: true,
      },
      {
        id: "iso-newly-disclosed",
        location: "Berlin, Germany",
        workModes: ["hybrid"],
        salaryText: null,
        cardLocation: "Berlin, Germany",
        cardBody: "EUR 95,000 / year",
        changed: true,
      },
      {
        id: "iso-usd-to-cad-same-symbol",
        location: "Remote",
        workModes: ["remote"],
        salaryText: "$150k - $190k USD",
        cardLocation: "Remote",
        cardBody: "$150k - $190k CAD",
        changed: true,
      },
      // Card-text-only work-mode changes (locationHint stays a bare place).
      {
        id: "text-onsite-to-remote",
        location: "London, UK",
        workModes: ["onsite"],
        cardLocation: "London, UK",
        cardBody: "Remote",
        changed: true,
      },
      {
        id: "text-onsite-to-hybrid",
        location: "London, UK",
        workModes: ["onsite"],
        cardLocation: "London, UK",
        cardBody: "Hybrid • Full-time",
        changed: true,
      },
      {
        id: "text-remote-to-onsite",
        location: "London, UK",
        workModes: ["remote"],
        cardLocation: "London, UK",
        cardBody: "Work mode: On-site",
        changed: true,
      },
      {
        id: "text-place-only-to-hybrid",
        location: "London, UK",
        workModes: [],
        cardLocation: "London, UK",
        cardBody: "Hybrid London",
        changed: true,
      },
      {
        id: "text-no-hint-now-remote",
        location: "Berlin, Germany",
        workModes: ["onsite"],
        cardBody: "Fully remote role",
        changed: true,
      },
      // Identical repeats and non-pay/non-mode prose must stay skipped.
      {
        id: "iso-eur-same",
        location: "Remote",
        workModes: ["remote"],
        salaryText: "EUR 90,000",
        cardLocation: "Remote",
        cardBody: "EUR 90,000 / year",
        changed: false,
      },
      {
        id: "iso-chf-same",
        location: "Zurich, Switzerland",
        workModes: ["hybrid"],
        salaryText: "CHF 130,000",
        cardLocation: "Zurich, Switzerland",
        cardBody: "CHF 130,000\nHybrid (2 days in office)",
        changed: false,
      },
      {
        id: "iso-trailing-usd-same",
        location: "Remote",
        workModes: ["remote"],
        salaryText: "120,000 USD",
        cardLocation: "Remote",
        cardBody: "120,000 USD annually",
        changed: false,
      },
      {
        id: "prose-not-pay-or-mode",
        location: "Remote",
        workModes: ["remote"],
        salaryText: null,
        cardLocation: "Remote",
        cardBody:
          "Posted 2026\nEUR team building back-office hybrid cloud tools and CAD 3D viewers. Raised EUR 15M Series A.",
        changed: false,
      },
      {
        id: "company-named-remote-stays-onsite",
        company: "Remote",
        location: "London, UK",
        workModes: ["onsite"],
        salaryText: null,
        cardLocation: "London, UK",
        cardBody: "Not remote. On-site engineering team.",
        changed: false,
      },
    ];

    const saved = store.saveFoundJobs({
      searchId: "s-iso-mode",
      jobs: cases.map((entry) =>
        baseJob({
          title: `Engineer ${entry.id}`,
          company: entry.company ?? "Acme Labs",
          location: entry.location,
          workModes: entry.workModes,
          salaryText: entry.salaryText ?? null,
          url: `https://board.example.test/jobs/${entry.id}`,
          sourceJobId: entry.id,
        }),
      ),
    });
    expect(saved.added).toHaveLength(cases.length);

    const cards = cases.map((entry) =>
      markBrowserExtractedCard(
        baseCard({
          url: `https://board.example.test/jobs/${entry.id}`,
          title: `Engineer ${entry.id}`,
          companyHint: entry.company ?? "Acme Labs",
          ...(entry.cardLocation ? { locationHint: entry.cardLocation } : {}),
          text: [
            `Engineer ${entry.id}`,
            entry.company ?? "Acme Labs",
            ...(entry.cardLocation ? [entry.cardLocation] : []),
            entry.cardBody,
          ].join("\n"),
          sourceJobId: entry.id,
        }),
      ),
    );
    const changedUrls = cards
      .filter((_, index) => cases[index]!.changed)
      .map((card) => card.url);

    expect(
      filterUnchangedBrowserRefreshUrls(
        store,
        cards,
        cards.map((card) => card.url),
      ),
    ).toEqual(changedUrls);
    const { read, skipped } = partitionBrowserReadCards(store, cards);
    expect(read.map((card) => card.url)).toEqual(changedUrls);
    expect(skipped.map((item) => item.reason)).toEqual(
      cases
        .filter((entry) => !entry.changed)
        .map(() => "unchanged_browser_card"),
    );
  } finally {
    store.close();
  }
});
