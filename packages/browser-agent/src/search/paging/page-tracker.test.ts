import { describe, expect, test } from "vitest";
import type { ListingCard } from "@nestor/contracts";
import { createPaginationWindowTracker } from "./page-tracker";
import { parseRelativePostingDate } from "../shared/posting-dates";

const MS_PER_DAY = 86_400_000;
const REF_MS = Date.parse("2026-12-08T12:00:00.000Z");

const makeCard = (id: number, daysAgo?: number): ListingCard => ({
  url: `https://board.example.test/jobs/${id}`,
  title: `Software Engineer ${id}`,
  text: `Software Engineer ${id}`,
  cardFingerprint: `fp-${id}`,
  sourceId: "board",
  sourceLabel: "Board",
  ...(daysAgo !== undefined
    ? { postedAt: new Date(REF_MS - daysAgo * MS_PER_DAY).toISOString() }
    : {}),
});

describe("parseRelativePostingDate", () => {
  test("parses relative labels, compact ages, and explicit/yearless dates", () => {
    expect(parseRelativePostingDate("Posted Today", REF_MS)).toBe(
      "2026-12-08T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("New", REF_MS)).toBe(
      "2026-12-08T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("Posted Yesterday", REF_MS)).toBe(
      "2026-12-07T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("Posted 3 Days Ago", REF_MS)).toBe(
      "2026-12-05T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("4d", REF_MS)).toBe(
      "2026-12-04T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("2w", REF_MS)).toBe(
      "2026-11-24T12:00:00.000Z",
    );
    expect(parseRelativePostingDate("1mo", REF_MS)).toBe(
      "2026-11-08T12:00:00.000Z",
    );
    // "30+ Days Ago" is strictly older than 30 full days.
    const thirtyPlus = Date.parse(
      parseRelativePostingDate("Posted 30+ Days Ago", REF_MS)!,
    );
    expect(thirtyPlus).toBeLessThan(REF_MS - 30 * MS_PER_DAY);

    // Explicit ISO and natural dates, including year-less month/day across year boundary.
    expect(parseRelativePostingDate("2026-12-05", REF_MS)).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    expect(parseRelativePostingDate("Dec 6, 2026", REF_MS)).toBe(
      "2026-12-06T00:00:00.000Z",
    );
    expect(parseRelativePostingDate("14 Nov 2026", REF_MS)).toBe(
      "2026-11-14T00:00:00.000Z",
    );
    expect(parseRelativePostingDate("Dec 6", REF_MS)).toBe(
      "2026-12-06T00:00:00.000Z",
    );
    expect(
      parseRelativePostingDate(
        "Dec 28",
        Date.parse("2027-01-03T12:00:00.000Z"),
      ),
    ).toBe("2026-12-28T00:00:00.000Z");

    // Ordinary prose is rejected so body text is never misread as a posting date.
    expect(
      parseRelativePostingDate(
        "Senior Backend Engineer with 5+ years experience",
        REF_MS,
      ),
    ).toBeNull();
  });
});

describe("createPaginationWindowTracker", () => {
  const weekCutoff = REF_MS - 7 * MS_PER_DAY;

  test("filters strictly dated out-of-window cards, keeps undated cards, and stops after 2 consecutive 100%-expired pages", () => {
    const tracker = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
    });

    const p1 = tracker.evaluatePage([
      makeCard(1, 1),
      makeCard(2, 3),
      makeCard(3), // undated
      makeCard(4, 10), // expired
    ]);
    expect(p1.keepCards.map((c) => c.url)).toEqual([
      "https://board.example.test/jobs/1",
      "https://board.example.test/jobs/2",
      "https://board.example.test/jobs/3",
    ]);
    expect(p1.outsideWindowOnPage).toBe(1);
    expect(p1.stopReason).toBeNull();

    const p2 = tracker.evaluatePage([makeCard(5, 9), makeCard(6, 12)]);
    expect(p2.keepCards).toEqual([]);
    expect(p2.stopReason).toBeNull();

    const p3 = tracker.evaluatePage([makeCard(7, 14), makeCard(8, 16)]);
    expect(p3.keepCards).toEqual([]);
    expect(p3.stopReason).toBe("posted_within");
    expect(p3.stopNote).toContain("7-day");
    expect(tracker.outsideWindowCount).toBe(5);
  });

  test("stops after 3 consecutive >=90%-expired chronological pages even with pinned/bumped fresh outliers", () => {
    const tracker = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
    });

    // Page 1 proves newest-first in-window inventory.
    expect(
      tracker.evaluatePage(
        Array.from({ length: 10 }, (_, i) => makeCard(i + 1, 2)),
      ).stopReason,
    ).toBeNull();

    // Pages 2–4 each have 1 pinned fresh card and 19 expired cards (95% expired).
    const noisyExpiredPage = (base: number, oldDays: number) => [
      makeCard(base, 1),
      ...Array.from({ length: 19 }, (_, i) => makeCard(base + i + 1, oldDays)),
    ];
    expect(
      tracker.evaluatePage(noisyExpiredPage(100, 10)).stopReason,
    ).toBeNull();
    expect(
      tracker.evaluatePage(noisyExpiredPage(200, 14)).stopReason,
    ).toBeNull();
    const p4 = tracker.evaluatePage(noisyExpiredPage(300, 20));
    expect(p4.stopReason).toBe("posted_within");
    expect(p4.keepCards).toHaveLength(1);
    expect(tracker.outsideWindowCount).toBe(57);
  });

  test("does not stop on oldest-first or unsorted pages where dates move newer", () => {
    const tracker = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
    });

    // Oldest-first board: page 1 is 30d old, page 2 is 20d old (newer!), page 3 is 2d old.
    expect(
      tracker.evaluatePage([makeCard(1, 30), makeCard(2, 29)]).stopReason,
    ).toBeNull();
    expect(
      tracker.evaluatePage([makeCard(3, 20), makeCard(4, 19)]).stopReason,
    ).toBeNull();
    const p3 = tracker.evaluatePage([makeCard(5, 2), makeCard(6, 1)]);
    expect(p3.stopReason).toBeNull();
    expect(p3.keepCards).toHaveLength(2);
  });

  test("stops Quick refresh after 2 consecutive chronological pages of all-seen cards, but never stops Thorough", () => {
    const known = new Set([
      "https://board.example.test/jobs/1/", // trailing slash tests normalization
      "https://board.example.test/jobs/2",
      "https://board.example.test/jobs/3",
      "https://board.example.test/jobs/4",
    ]);

    const quickTracker = createPaginationWindowTracker({ depth: "quick" });
    expect(
      quickTracker.evaluatePage([makeCard(1, 1), makeCard(2, 2)], known)
        .stopReason,
    ).toBeNull();
    const secondQuick = quickTracker.evaluatePage(
      [makeCard(3, 3), makeCard(4, 4)],
      known,
    );
    expect(secondQuick.stopReason).toBe("already_seen");
    expect(secondQuick.stopNote).toContain("Quick refresh");

    const thoroughTracker = createPaginationWindowTracker({
      depth: "thorough",
    });
    expect(
      thoroughTracker.evaluatePage([makeCard(1, 1), makeCard(2, 2)], known)
        .stopReason,
    ).toBeNull();
    expect(
      thoroughTracker.evaluatePage([makeCard(3, 3), makeCard(4, 4)], known)
        .stopReason,
    ).toBeNull();
  });

  test("does not stop on identical old medians, ignores single-pin sparsely dated pages, and deduplicates outsideWindowCount by URL", () => {
    // 1. Two pages with identical old medians never prove newest-first order.
    const oldestFirst = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
    });
    expect(
      oldestFirst.evaluatePage([makeCard(1, 20), makeCard(2, 20)]).stopReason,
    ).toBeNull();
    expect(
      oldestFirst.evaluatePage([makeCard(3, 20), makeCard(4, 20)]).stopReason,
    ).toBeNull();
    const freshPage = oldestFirst.evaluatePage([
      makeCard(5, 1),
      makeCard(6, 2),
    ]);
    expect(freshPage.stopReason).toBeNull();
    expect(freshPage.keepCards).toHaveLength(2);

    // 2. One dated pin among undated already-seen cards does not trigger Quick stop.
    const known = new Set([
      "https://board.example.test/jobs/10",
      "https://board.example.test/jobs/11",
      "https://board.example.test/jobs/12",
      "https://board.example.test/jobs/13",
      "https://board.example.test/jobs/14",
      "https://board.example.test/jobs/15",
    ]);
    const sparseTracker = createPaginationWindowTracker({ depth: "quick" });
    expect(
      sparseTracker.evaluatePage(
        [makeCard(10, 1), makeCard(11), makeCard(12)],
        known,
      ).stopReason,
    ).toBeNull();
    expect(
      sparseTracker.evaluatePage(
        [makeCard(13, 2), makeCard(14), makeCard(15)],
        known,
      ).stopReason,
    ).toBeNull();

    // 3. Repeated old URL across pages counts once, and clears if later seen fresh.
    const dedupTracker = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
    });
    dedupTracker.evaluatePage([makeCard(50, 20), makeCard(51, 2)]);
    dedupTracker.evaluatePage([makeCard(50, 20), makeCard(52, 2)]);
    expect(dedupTracker.outsideWindowCount).toBe(1);
    dedupTracker.evaluatePage([makeCard(50, 1), makeCard(53, 2)]);
    expect(dedupTracker.outsideWindowCount).toBe(0);
  });

  test("stops Quick refresh after 3 consecutive already-seen undated pages while Thorough keeps scanning", () => {
    const known = new Set(
      Array.from(
        { length: 9 },
        (_, i) => `https://board.example.test/jobs/${i + 1}`,
      ),
    );
    const quick = createPaginationWindowTracker({ depth: "quick" });
    const p1 = quick.evaluatePage(
      [makeCard(1), makeCard(2), makeCard(3)],
      known,
    );
    const p2 = quick.evaluatePage(
      [makeCard(4), makeCard(5), makeCard(6)],
      known,
    );
    const p3 = quick.evaluatePage(
      [makeCard(7), makeCard(8), makeCard(9)],
      known,
    );

    expect(p1.isUndatedPage).toBe(true);
    expect(p1.stopReason).toBeNull();
    expect(p2.stopReason).toBeNull();
    expect(p3.stopReason).toBe("already_seen");
    expect(p3.stopNote).toContain("3 consecutive undated pages");
    expect(p3.progress).toMatchObject({
      pagesEvaluated: 3,
      undatedPagesEvaluated: 3,
      consecutiveUndatedPages: 3,
      totalUniqueCards: 9,
      undatedUniqueCards: 9,
      alreadySeenOnPage: 3,
      consecutiveAllSeenPages: 3,
    });

    const thorough = createPaginationWindowTracker({ depth: "thorough" });
    expect(
      thorough.evaluatePage([makeCard(1), makeCard(2), makeCard(3)], known)
        .stopReason,
    ).toBeNull();
    expect(
      thorough.evaluatePage([makeCard(4), makeCard(5), makeCard(6)], known)
        .stopReason,
    ).toBeNull();
    expect(
      thorough.evaluatePage([makeCard(7), makeCard(8), makeCard(9)], known)
        .stopReason,
    ).toBeNull();
  });

  test("stops duplicate pagination loops after 2 consecutive zero-net-new-URL pages on both undated and dated feeds", () => {
    const undated = createPaginationWindowTracker({ depth: "thorough" });
    const first = undated.evaluatePage([makeCard(1), makeCard(2)]);
    const repeat1 = undated.evaluatePage([makeCard(1), makeCard(2)]);
    const repeat2 = undated.evaluatePage([makeCard(1), makeCard(2)]);
    expect(first.newUniqueOnPage).toBe(2);
    expect(first.stopReason).toBeNull();
    expect(repeat1.newUniqueOnPage).toBe(0);
    expect(repeat1.stopReason).toBeNull();
    expect(repeat2.newUniqueOnPage).toBe(0);
    expect(repeat2.stopReason).toBe("duplicate_loop");
    expect(repeat2.progress.consecutiveZeroNetNewPages).toBe(2);

    const dated = createPaginationWindowTracker({ depth: "thorough" });
    expect(
      dated.evaluatePage([makeCard(10, 1), makeCard(11, 2)]).stopReason,
    ).toBeNull();
    expect(
      dated.evaluatePage([makeCard(10, 1), makeCard(11, 2)]).stopReason,
    ).toBeNull();
    expect(
      dated.evaluatePage([makeCard(10, 1), makeCard(11, 2)]).stopReason,
    ).toBe("duplicate_loop");
  });

  test("listsOnlyActiveOpenings keeps older active postings and walks past Quick already-seen pages while still stopping duplicate loops", () => {
    const tracker = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
      listsOnlyActiveOpenings: true,
    });

    const p1 = tracker.evaluatePage([makeCard(1, 2), makeCard(2, 45)]);
    expect(p1.keepCards.map((c) => c.url)).toEqual([
      "https://board.example.test/jobs/1",
      "https://board.example.test/jobs/2",
    ]);
    expect(p1.outsideWindowOnPage).toBe(0);
    expect(p1.stopReason).toBeNull();

    const p2 = tracker.evaluatePage([makeCard(3, 90), makeCard(4, 120)]);
    expect(p2.keepCards.map((c) => c.url)).toEqual([
      "https://board.example.test/jobs/3",
      "https://board.example.test/jobs/4",
    ]);
    expect(p2.stopReason).toBeNull();
    expect(tracker.outsideWindowCount).toBe(0);

    // Active-only catalogs continue past 2 consecutive already-seen pages in Quick mode
    // so unseen active openings on deeper pages are never missed.
    const known = new Set([
      "https://board.example.test/jobs/10",
      "https://board.example.test/jobs/11",
      "https://board.example.test/jobs/12",
      "https://board.example.test/jobs/13",
    ]);
    const repeat = createPaginationWindowTracker({
      postedWithinCutoffMs: weekCutoff,
      postedWithinDays: 7,
      depth: "quick",
      listsOnlyActiveOpenings: true,
    });
    expect(
      repeat.evaluatePage([makeCard(10, 1), makeCard(11, 2)], known).stopReason,
    ).toBeNull();
    expect(
      repeat.evaluatePage([makeCard(12, 3), makeCard(13, 4)], known).stopReason,
    ).toBeNull();
    const page3 = repeat.evaluatePage(
      [makeCard(14, 45), makeCard(15, 60)],
      known,
    );
    expect(page3.stopReason).toBeNull();
    expect(page3.keepCards.map((c) => c.url)).toEqual([
      "https://board.example.test/jobs/14",
      "https://board.example.test/jobs/15",
    ]);
    expect(repeat.outsideWindowCount).toBe(0);

    // Duplicate-page loop protection still stops broken repeating pagination.
    expect(
      repeat.evaluatePage([makeCard(14, 45), makeCard(15, 60)], known)
        .stopReason,
    ).toBeNull();
    expect(
      repeat.evaluatePage([makeCard(14, 45), makeCard(15, 60)], known)
        .stopReason,
    ).toBe("duplicate_loop");
  });
});
