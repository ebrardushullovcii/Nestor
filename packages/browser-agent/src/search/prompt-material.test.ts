import { describe, expect, test } from "vitest";
import {
  encodePageTextWithShared,
  intersectSharedLinks,
  shareDescriptionBlocks,
  shareDescriptionEndings,
  sharePageText,
  splitLinksOnEveryPage,
  splitLinksWithShared,
  textCoveredBy,
  uncoveredLines,
  withoutRepeatedBlocks,
} from "./prompt-material";

const paragraph = (label: string) =>
  `${label}: the synthetic team builds and runs the order service that venues use during every shift of the day.`;

test("shared fit paragraphs keep exact per-listing text and order, while keeping short eligibility lines inline", () => {
  const repeated = `${paragraph("Shared café 🍋")} ${paragraph("Company boilerplate")}\n\n`;
  const shortEligibility =
    "This is a full-time remote opportunity. We are considering candidates from US and Canada only (EST time zone).\n\n";
  const single = paragraph("Unique");
  const bodies = [
    `${repeated}${shortEligibility}Own duties A\n\n${repeated}Schedule A`,
    `${shortEligibility}Own duties B\n\n${repeated}Schedule B`,
    single,
  ];
  const { descriptionBlocks, listings } = shareDescriptionBlocks(
    bodies.map((description, id) => ({ id, description })),
  );
  expect(descriptionBlocks).toEqual({ "0": repeated });
  expect(listings).toEqual([
    {
      id: 0,
      description: [0, `${shortEligibility}Own duties A\n\n`, 0, "Schedule A"],
    },
    {
      id: 1,
      description: [`${shortEligibility}Own duties B\n\n`, 0, "Schedule B"],
    },
    { id: 2, description: single },
  ]);
  for (const { id, description } of listings) {
    const expanded = Array.isArray(description)
      ? description
          .map((part) =>
            typeof part === "number" ? descriptionBlocks?.[String(part)] : part,
          )
          .join("")
      : description;
    expect(Buffer.from(expanded)).toEqual(Buffer.from(bodies[id]));
  }
  const tiny = ["Hi", "Hi"].map((description, id) => ({ id, description }));
  expect(shareDescriptionBlocks(tiny)).toEqual({ listings: tiny });
});

test("shared description endings preserve the exact text and its own listing ids", () => {
  const footer = `\n\n${paragraph("Footer")}\nHours: 08:00–16:00\n`;
  const bodies = [
    `Own duties A${footer}`,
    "Own duties B\nHours: 09:00–16:00\n",
    `Own duties C${footer}`,
  ];
  const { descriptionEndings, listings } = shareDescriptionEndings(
    bodies.map((description, id) => ({ id, description })),
  );
  const descriptions = listings.map(({ description }) => description);
  expect(descriptionEndings).toEqual([{ ids: [0, 2], text: footer }]);
  expect(descriptions).toEqual(["Own duties A", bodies[1], "Own duties C"]);
  expect(
    descriptions.map(
      (text, id) =>
        text +
        (descriptionEndings.find((ending) => ending.ids.includes(id))?.text ??
          ""),
    ),
  ).toEqual(bodies);
});

describe("page material without its own copies", () => {
  test("a body is covered by its page text across different line breaks and spacing", () => {
    const page =
      "Site menu\nRole description and responsibilities\nDamia builds\nthings.\nFooter";
    expect(
      textCoveredBy(
        "Role description and responsibilitiesDamia builds things.",
        page,
      ),
    ).toBe(true);
    expect(textCoveredBy("A line the page never shows.", page)).toBe(false);
    expect(textCoveredBy("Anything", "")).toBe(false);
  });

  test("a block the page repeated verbatim is kept once, single repeated lines stay", () => {
    const body = [
      "Header",
      paragraph("One"),
      "",
      paragraph("Two"),
      paragraph("Three"),
      "Requirements",
      "TypeScript and React",
      "Nice to have",
      "TypeScript and React",
      paragraph("One"),
      "",
      paragraph("Two"),
      paragraph("Three"),
      "Apply now",
    ].join("\n");
    const once = withoutRepeatedBlocks(body);
    expect(once.split(paragraph("One"))).toHaveLength(2);
    expect(once.split(paragraph("Three"))).toHaveLength(2);
    expect(once.split("TypeScript and React")).toHaveLength(3);
    expect(once).toContain("Apply now");
    expect(withoutRepeatedBlocks("short\ntext")).toBe("short\ntext");
  });

  test("links on every page are listed once and each page keeps its own", () => {
    const nav = { label: "Jobs", url: "https://board.example.test/jobs" };
    const apply = (id: number) => ({
      label: "Apply",
      url: `https://board.example.test/apply/${id}`,
    });
    const split = splitLinksOnEveryPage([
      [nav, apply(1)],
      [apply(2), nav],
    ]);
    expect(split.shared).toEqual([nav]);
    expect(split.own).toEqual([[apply(1)], [apply(2)]]);
    expect(splitLinksOnEveryPage([[nav]])).toEqual({
      shared: [],
      own: [[nav]],
    });
  });

  test("exact shared text can be reconstructed on each page, in order", () => {
    const header = "All jobs\n\nPost a job\n";
    const footer = "About\n\nContact support";
    const input = [
      `Role A\n\n${header}Responsibilities for role A\n${footer}`,
      `Role B\n${header}Responsibilities for role B\n${header}More B\n${footer}`,
      `Role C\n${header}Requirements unique to C\n${footer}`,
    ];
    const { shared, pages } = sharePageText(input);
    expect(shared).toEqual([header, footer]);
    expect(pages).toEqual([
      ["Role A\n\n", 0, "Responsibilities for role A\n", 1],
      ["Role B\n", 0, "Responsibilities for role B\n", 0, "More B\n", 1],
      ["Role C\n", 0, "Requirements unique to C\n", 1],
    ]);
    expect(
      pages.map((page) =>
        typeof page === "string"
          ? page
          : page
              .map((piece) =>
                typeof piece === "number" ? shared[piece] : piece,
              )
              .join(""),
      ),
    ).toEqual(input);
    expect(sharePageText([input[0]])).toEqual({
      shared: [],
      pages: [input[0]],
    });
  });

  test("pinned source chrome encodes single-page tails and subsets losslessly", () => {
    const header = "All jobs\n\nPost a job\n";
    const mid = "Posted 5 days ago\n\nApply now\n";
    const footer = "About\n\nContact support";
    const pinnedText = [header, mid, footer];

    // Single-page tail that lacks `mid` still references `header` (0) and `footer` (2).
    const singlePage = `Role Tail\n${header}Unique duties\n${footer}`;
    const encoded = encodePageTextWithShared(singlePage, pinnedText);
    expect(encoded).toEqual(["Role Tail\n", 0, "Unique duties\n", 2]);
    expect(
      (encoded as Array<string | number>)
        .map((piece) => (typeof piece === "number" ? pinnedText[piece] : piece))
        .join(""),
    ).toBe(singlePage);

    const nav1 = { label: "Jobs", url: "https://board.example.test/jobs" };
    const nav2 = { label: "About", url: "https://board.example.test/about" };
    const category = {
      label: "Backend",
      url: "https://board.example.test/cat/backend",
    };
    const apply = {
      label: "Apply",
      url: "https://board.example.test/apply/tail",
    };
    // Exact match on a 1-page tail batch keeps pinned shared links verbatim.
    expect(splitLinksWithShared([[nav1, nav2, apply]], [nav1, nav2])).toEqual({
      shared: [nav1, nav2],
      own: [[apply]],
    });
    // Missing pinned link returns null and intersectSharedLinks refines truthfully.
    expect(
      splitLinksWithShared([[nav1, nav2, apply]], [nav1, nav2, category]),
    ).toBeNull();
    expect(
      intersectSharedLinks([[nav1, nav2, apply]], [nav1, nav2, category]),
    ).toEqual([nav1, nav2]);
  });

  test("uncoveredLines drops covered body and synthetic Published description headers while keeping genuinely missing lines/clauses and short non-substring terms", () => {
    const visibleBody = [
      "Build distributed TypeScript services for European venues.",
      "Collaborate with product and infrastructure engineers across Europe.",
      "We focus on customer reliability and fast incident recovery.",
    ].join("\n");
    const pageText = `Site header\n${visibleBody}\nSite footer`;

    // Entirely covered body + orphaned Published description header -> empty string.
    expect(
      uncoveredLines(
        `${visibleBody}\n\nPublished description:\n- Build distributed TypeScript services for European venues.`,
        pageText,
      ),
    ).toBe("");

    // Single missing JSON-LD line -> returns ONLY that line, never re-sending the visible body!
    expect(
      uncoveredLines(
        `${visibleBody}\n\nPublished description:\nOnly residents of Germany may apply.`,
        pageText,
      ),
    ).toBe("Only residents of Germany may apply.");

    // Long single-line JSON-LD prose where 2 sentences are already on the page and 1 sentence is new ->
    // keeps ONLY the genuinely missing sentence verbatim.
    const singleLinePublished = [
      "Build distributed TypeScript services for European venues.",
      "Collaborate with product and infrastructure engineers across Europe.",
      "Must hold EU work authorization before start date.",
      "We focus on customer reliability and fast incident recovery.",
    ].join(" ");
    expect(uncoveredLines(singleLinePublished, pageText)).toBe(
      "Must hold EU work authorization before start date.",
    );

    // Short terms ("US", "No") must NOT falsely match inside longer words ("focus", "know").
    expect(uncoveredLines("US\nNo", pageText)).toBe("US\nNo");

    // Empty pageText keeps full description.
    expect(uncoveredLines("Only JSON-LD duties.", "")).toBe(
      "Only JSON-LD duties.",
    );
  });

  test("technical and currency symbols keep different facts apart while punctuation, bullets and spacing still fold", () => {
    const pageText = [
      "Site header",
      "Experience with C required for embedded firmware work.",
      "C required",
      "Salary: €50,000 per year",
      "Hybrid: 40% in office",
      "Footer",
    ].join("\n");

    expect(uncoveredLines("C++ required", pageText)).toBe("C++ required");
    expect(uncoveredLines("C# required", pageText)).toBe("C# required");
    expect(
      uncoveredLines(
        "Experience with C++ required for embedded firmware work.",
        pageText,
      ),
    ).toBe("Experience with C++ required for embedded firmware work.");
    expect(uncoveredLines("Salary: $50,000 per year", pageText)).toBe(
      "Salary: $50,000 per year",
    );
    expect(uncoveredLines("Hybrid: 60% in office", pageText)).toBe(
      "Hybrid: 60% in office",
    );
    expect(textCoveredBy("C++ required", pageText)).toBe(false);
    expect(textCoveredBy("Salary: $50,000 per year", pageText)).toBe(false);

    // The same facts rendered differently are still one copy.
    expect(
      uncoveredLines(
        [
          "• Experience with C required for embedded firmware work",
          "- Salary — € 50,000 per year",
          "Hybrid: 40 % in office",
        ].join("\n"),
        pageText,
      ),
    ).toBe("");
    expect(
      textCoveredBy(
        "Experience with C required for\nembedded firmware work.\nSalary: €50,000 per year",
        pageText,
      ),
    ).toBe(true);
    expect(
      uncoveredLines(
        "+ Strong C++ and C# skills",
        "Benefits\nStrong C++ and C# skills\nFooter",
      ),
    ).toBe("");
  });
});
