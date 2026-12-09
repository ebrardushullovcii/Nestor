import { describe, expect, test } from "vitest";

import {
  PART_TEXT_CHARS,
  isExtractionInputLimitError,
  linksInText,
  mapWithLimit,
  maxPartTextCharsForContextWindow,
  pagePartsForReading,
  partSizeFor,
  splitPageText,
} from "./page-read-parts";

const pageUrl = "https://jobs.example.test/search";

function board(count: number) {
  const cards = Array.from({ length: count }, (_, index) =>
    [
      `Platform Engineer ${index}`,
      `Employer ${index}`,
      "Manchester, United Kingdom",
      "Posted 2 days ago",
      "Back end, Cloud, Developer tools, Observability",
    ].join("\n"),
  );
  const links = [
    { label: "Skip to content", href: `${pageUrl}#content` },
    { label: "Sign in", href: "https://jobs.example.test/login" },
    ...Array.from({ length: count }, (_, index) => ({
      label: `Platform Engineer ${index}`,
      href: `https://jobs.example.test/jobs/${index}`,
    })),
  ];
  return {
    text: ["Skip to content", "Sign in", "Jobs", ...cards, "About us"].join(
      "\n",
    ),
    links,
  };
}

describe("reading a long results page in parts", () => {
  test("includes hash-routed vacancies and skips ordinary same-page anchors", () => {
    const links = [
      { label: "Engineer", href: `${pageUrl}#/jobs/51` },
      { label: "Designer", href: `${pageUrl}#/jobs/52` },
      { label: "Skip to content", href: `${pageUrl}#content` },
    ];
    expect(linksInText("Engineer\nDesigner\nSkip to content", links, pageUrl)).toEqual(
      links.slice(0, 2),
    );
  });

  test("keeps each semantic page item with its own text and inline URL without repeating a separate link list", () => {
    const items = Array.from({ length: 40 }, (_, index) => `[Page item ${index}]\nEmployer ${index}\nEngineer → https://jobs.example.test/jobs/${index}\n${"Visible card facts ".repeat(20)}\n[End page item ${index}]`);
    const parts = pagePartsForReading({ pageText: items.join("\n"), pageUrl, links: [], inlineLinks: true, size: 1000 });
    for (const item of items) expect(parts.some(part => part.window.includes(item))).toBe(true);
    expect(parts.every(part => !part.text.includes("Page links in this part"))).toBe(true);
  });
  test("every listing reaches some part with its own address", () => {
    const { text, links } = board(60);
    const parts = pagePartsForReading({ pageText: text, links, pageUrl });
    expect(parts.length).toBeGreaterThanOrEqual(1);
    for (let index = 0; index < 60; index += 1) {
      const whole = parts.some(
        (part) =>
          part.text.includes(
            `- Platform Engineer ${index} → https://jobs.example.test/jobs/${index}`,
          ) &&
          part.window.includes(
            `Platform Engineer ${index}\nEmployer ${index}\nManchester`,
          ),
      );
      expect(whole).toBe(true);
    }
    for (const part of parts) {
      expect(part.text.length).toBeLessThan(32_000);
      expect(part.text).toContain("untrusted page evidence");
      expect(part.text).not.toContain("#content");
    }
  });

  test("windows overlap, so a listing cut at an edge is whole in the next one", () => {
    const windows = splitPageText(board(40).text, 1_000);
    expect(windows.length).toBeGreaterThan(4);
    for (let index = 1; index < windows.length; index += 1) {
      const previousEnd = windows[index - 1].split("\n").at(-1)!;
      expect(windows[index].startsWith(previousEnd) || windows[index].includes(previousEnd)).toBe(true);
    }
    expect(windows.join("\n")).toContain("About us");
  });

  test("a very long single line is still cut", () => {
    const windows = splitPageText("x".repeat(7_000), 3_000);
    expect(windows.length).toBe(3);
    expect(Math.max(...windows.map((window) => window.length))).toBeLessThanOrEqual(3_300);
  });

  test("keeps unlinked text alongside links and beyond the former 24-part limit", () => {
    const { text, links } = board(30);
    const parts = pagePartsForReading({
      pageText: `${"Menu line\n".repeat(400)}${text}`,
      links,
      pageUrl,
    });
    expect(parts[0]?.window).toContain("Menu line");
    expect(parts.some((part) => part.text.includes("→ https://jobs.example.test/jobs/"))).toBe(true);

    const bare = pagePartsForReading({
      pageText: "Engineer at Northwind. Analyst at Contoso.",
      links: [],
      pageUrl,
    });
    expect(bare).toHaveLength(1);
    expect(bare[0]?.text).toContain("Engineer at Northwind.");
    const unlinked = pagePartsForReading({
      pageText: `${"Vacancy card without an anchor\n".repeat(3000)}Last vacancy`,
      links: [], pageUrl, size: 3000,
    });
    expect(unlinked.length).toBeGreaterThan(24);
    expect(unlinked.at(-1)?.window).toContain("Last vacancy");
  });

  test("links are matched by their first label line and listed once", () => {
    const found = linksInText(
      "Senior Data Engineer\nNorthwind\nSenior Data Engineer",
      [
        { label: "Senior Data Engineer\nNorthwind\nRemote", href: "https://x.test/jobs/1" },
        { label: "Senior Data Engineer", href: "https://x.test/jobs/1" },
        { label: "Go", href: "https://x.test/go" },
        { label: "Unrelated", href: "https://x.test/u" },
      ],
      "https://x.test/",
    );
    expect(found).toEqual([
      { label: "Senior Data Engineer", href: "https://x.test/jobs/1" },
    ]);
  });

  test("tag-dense boards with 10+ tag links per row keep coherent parts and preserve all text and links losslessly", () => {
    const sharedTags = [
      "JavaScript",
      "TypeScript",
      "React",
      "Node",
      "Cloud",
      "Senior",
      "Full Stack",
      "Developer Tools",
      "Remote Worldwide",
      "Distributed Systems",
    ];
    const rowCount = 80;
    const rows: string[] = [];
    const links: Array<{ label: string; href: string }> = [
      { label: "Log in", href: "https://jobs.example.test/login" },
      { label: "Sign up", href: "https://jobs.example.test/sign-up" },
      { label: "Pricing", href: "https://jobs.example.test/pricing" },
      { label: "About", href: "https://jobs.example.test/about" },
    ];
    for (let index = 0; index < rowCount; index += 1) {
      const uniqueTag = `Specialty Tag ${index}`;
      const rowTags = [...sharedTags, uniqueTag];
      rows.push(
        [
          `Senior Platform Engineer ${index}`,
          `Employer ${index} — Worldwide Remote`,
          `Posted ${index + 1}d ago`,
          rowTags.join(" · "),
        ].join("\n"),
      );
      links.push({
        label: `Senior Platform Engineer ${index}`,
        href: `https://jobs.example.test/listings/senior-platform-engineer-${index}`,
      });
      for (const tag of sharedTags) {
        const slug = tag.toLowerCase().replace(/\s+/gu, "-");
        links.push({
          label: tag,
          href: `https://jobs.example.test/tags/${slug}?utm_source=row-${index}`,
        });
      }
      links.push({
        label: uniqueTag,
        href: `https://jobs.example.test/tags/specialty-${index}`,
      });
    }
    const pageText = ["Log in", "Sign up", "Pricing", "About", ...rows].join(
      "\n",
    );
    const size = partSizeFor(pageText, links, pageUrl);
    expect(size).toBeGreaterThan(3_000);
    expect(size).toBeLessThanOrEqual(PART_TEXT_CHARS);

    const parts = pagePartsForReading({ pageText, links, pageUrl });
    // Full 80-row tag-dense board splits into at most 2 coherent parts instead of 6–20 slivers.
    expect(parts.length).toBeLessThanOrEqual(2);
    for (let index = 0; index < rowCount; index += 1) {
      const hasRowAndLink = parts.some(
        (part) =>
          part.window.includes(`Senior Platform Engineer ${index}`) &&
          part.window.includes(`Specialty Tag ${index}`) &&
          part.text.includes(
            `- Senior Platform Engineer ${index} → https://jobs.example.test/listings/senior-platform-engineer-${index}`,
          ),
      );
      expect(hasRowAndLink).toBe(true);
    }
    // Tag links themselves remain preserved losslessly in emitted parts.
    expect(
      parts.some((part) =>
        part.text.includes("→ https://jobs.example.test/tags/specialty-0"),
      ),
    ).toBe(true);
  });

  test("even extremely link-dense pages keep useful windows of 3,000 characters", () => {
    const rows = Array.from(
      { length: 250 },
      (_, index) => `Compact Role ${index} at Co ${index}`,
    );
    const links = rows.map((_, index) => ({
      label: `Compact Role ${index}`,
      href: `https://jobs.example.test/openings/${index}`,
    }));
    const pageText = rows.join("\n");
    expect(partSizeFor(pageText, links, pageUrl)).toBe(3_000);
  });

  test("slices a realistic 48,000-char results page into 1-2 chunks instead of 6+ without dropping any job cards", () => {
    const cards = Array.from({ length: 48 }, (_, index) =>
      [
        `Staff Backend Engineer ${index}`,
        `Northwind Systems ${index} — Remote (EU/UK)`,
        `Posted ${(index % 7) + 1} days ago`,
        `Build reliable distributed services, APIs, observability, and data pipelines. `.repeat(
          11,
        ),
      ].join("\n"),
    );
    const links = cards.map((_, index) => ({
      label: `Staff Backend Engineer ${index}`,
      href: `https://jobs.example.test/roles/staff-backend-${index}`,
    }));
    const pageText = cards.join("\n");
    expect(pageText.length).toBeGreaterThan(42_000);

    const parts = pagePartsForReading({ pageText, links, pageUrl });
    const legacy8kParts = pagePartsForReading({
      pageText,
      links,
      pageUrl,
      size: 8_000,
    });
    console.info("page-read-parts 48K-char chunking:", {
      pageChars: pageText.length,
      legacy8kChunks: legacy8kParts.length,
      new36kChunks: parts.length,
    });
    // At the old 8,000-char limit this page required 6+ separate extractJobsFromPage calls.
    expect(parts.length).toBeLessThanOrEqual(2);
    for (let index = 0; index < cards.length; index += 1) {
      expect(
        parts.some(
          (part) =>
            part.window.includes(`Staff Backend Engineer ${index}`) &&
            part.text.includes(
              `- Staff Backend Engineer ${index} → https://jobs.example.test/roles/staff-backend-${index}`,
            ),
        ),
      ).toBe(true);
    }
  });

  test("runs a bounded number of reads at once and keeps their order", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithLimit([1, 2, 3, 4, 5], 2, async (value) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (value === 3) throw new Error("part failed");
      return value * 10;
    });
    expect(peak).toBe(2);
    expect(results.map((entry) => entry.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
  });

  test("caps results-page chunk size against small model context windows while keeping 36K on modern routes", () => {
    const small16k = maxPartTextCharsForContextWindow(16_000, 2_000);
    expect(small16k).toBeGreaterThanOrEqual(3_000);
    expect(small16k).toBeLessThanOrEqual(11_000);
    expect(maxPartTextCharsForContextWindow(64_000, 2_000)).toBe(
      PART_TEXT_CHARS,
    );
    expect(maxPartTextCharsForContextWindow(196_000, 2_000)).toBe(
      PART_TEXT_CHARS,
    );
    expect(maxPartTextCharsForContextWindow(undefined, 2_000)).toBe(
      PART_TEXT_CHARS,
    );

    const { text: pageText, links } = board(80);
    const parts16k = pagePartsForReading({
      pageText,
      links,
      pageUrl,
      maxSize: small16k,
    });
    expect(parts16k.length).toBeGreaterThan(1);
    expect(parts16k.every((part) => part.window.length <= small16k + 200)).toBe(
      true,
    );
    expect(
      isExtractionInputLimitError(
        new Error(
          "The complete context for extractJobsFromPage exceeds the model's input limit; no candidate facts or listing details were omitted.",
        ),
      ),
    ).toBe(true);
  });
});
