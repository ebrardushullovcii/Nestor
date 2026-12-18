import type {
  JobFinderSettings,
  ResumeRenderDocument,
} from "@nestor/contracts";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";

import { listLocalResumeTemplates } from "./job-finder-resume-catalog";
import {
  renderCoverLetterHtml,
  renderResumeTemplateHtml,
} from "./job-finder-resume-renderer";

// R12: Senior Brief exported its wrapped contact line as
// "| github.com/... | linkedin.com/..." because every item after the first
// drew a separator in front of itself, including the first item on a new line.

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const settings = { fontPreset: "inter_requisite" } as JobFinderSettings;

const resume: ResumeRenderDocument = {
  fullName: "Avery Quinn",
  headline: "Senior Platform Engineer",
  location: "Lisbon, Portugal",
  contactItems: [
    { field: "email", text: "avery.quinn.engineering@example.test" },
    { field: "phone", text: "+351 210 000 000" },
    {
      field: "personalWebsiteUrl",
      text: "https://avery-quinn-portfolio.example.test/",
    },
    { field: "githubUrl", text: "https://github.example.test/avery-quinn-dev" },
    {
      field: "linkedinUrl",
      text: "https://linkedin.example.test/in/avery-quinn-platform-0000",
    },
  ],
  sections: [
    {
      id: "section_skills",
      kind: "skills",
      label: "Core Skills",
      text: null,
      bullets: [
        "TypeScript",
        "Kubernetes",
        "PostgreSQL",
        "Terraform",
        "Observability and incident response",
        "Distributed systems design",
        "Go",
        "gRPC",
        "Event-driven architecture",
        "Release engineering",
        "Capacity planning",
        "Developer experience tooling",
      ].map((text, index) => ({ id: `skill_${index}`, text })),
      entries: [],
    },
  ],
};

const allCoreSkillTexts = resume.sections[0]!.bullets.map(
  (bullet) => bullet.text,
);

/** The rendered lines of each separated list, with each item's generated text. */
async function wrappedLists(html: string) {
  const page = await browser.newPage({
    viewport: { width: 816, height: 1056 },
  });
  try {
    await page.emulateMedia({ media: "print" });
    await page.setContent(html);
    return await page.evaluate(() => {
      const lists = [
        ...document.querySelectorAll(
          "header .meta, header .meta-pill-list, header .meta-stack, .skill-pill-list",
        ),
      ];
      return lists.map((list) => {
        const items = [...list.children].map((item) => ({
          top: Math.round(item.getBoundingClientRect().top),
          before: getComputedStyle(item, "::before").content,
          after: getComputedStyle(item, "::after").content,
        }));
        const lines = new Map<number, typeof items>();
        for (const item of items) {
          lines.set(item.top, [...(lines.get(item.top) ?? []), item]);
        }
        return {
          className: list.className,
          lines: [...lines.values()],
        };
      });
    });
  } finally {
    await page.close();
  }
}

const isGlyph = (content: string) => content !== "none" && content !== "normal";

interface PdfLinkAnnotation {
  subtype?: string | undefined;
  url?: string | undefined;
  rect?: number[] | undefined;
}

async function readPdfPage(page: Page, pageNumber = 1) {
  const pdf = await getDocument({
    data: new Uint8Array(await page.pdf({ preferCSSPageSize: true })),
    useWorkerFetch: false,
    isEvalSupported: false,
  }).promise;
  try {
    const current = await pdf.getPage(pageNumber);
    const text = (await current.getTextContent()).items
      .map((item) =>
        "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
      )
      .join("");
    const links = (await current.getAnnotations()) as PdfLinkAnnotation[];
    return { text, links, pages: pdf.numPages };
  } finally {
    await pdf.destroy();
  }
}

/**
 * Matches an exact ordered sequence of words and punctuation through ordinary
 * single-line wraps (a single space, a single line break between words, or a
 * line break immediately after an in-word hyphen). Rejects dropped, added,
 * split, merged or reordered words/delimiters, blank lines, and orphaned
 * leading delimiters on the next line.
 */
function wrappedPhrasePattern(expected: string): RegExp {
  const escape = (part: string) =>
    part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const tokenPattern = (token: string) =>
    token
      .split(/(?<=\p{L}|\p{N})-(?=\p{L}|\p{N})/u)
      .map(escape)
      .join("-(?:[ \\t]*\\n[ \\t]*)?");
  const tokens = expected.trim().split(" ").map(tokenPattern);
  return new RegExp(
    `(?:^|\\s)(${tokens.join("(?: |[ \\t]*\\n[ \\t]*)")})(?=$|\\s)`,
    "u",
  );
}

function indexOfWrappedPhrase(text: string, expected: string): number {
  const match = wrappedPhrasePattern(expected).exec(text);
  if (!match || match.index === undefined) return -1;
  return match.index + (match[0].length - match[1]!.length);
}

function hasClickableRect(rect: number[] | undefined): boolean {
  return (
    Array.isArray(rect) &&
    rect.length === 4 &&
    rect.every((value) => Number.isFinite(value)) &&
    rect[2]! > rect[0]! &&
    rect[3]! > rect[1]!
  );
}

function expectClickableDestinations(
  links: readonly PdfLinkAnnotation[],
  destinations: readonly string[],
) {
  expect(links.length).toBeGreaterThanOrEqual(destinations.length);
  for (const link of links) {
    expect(link.subtype).toBe("Link");
    expect(destinations).toContain(link.url);
    expect(hasClickableRect(link.rect)).toBe(true);
  }
  expect(new Set(links.map((link) => link.url))).toEqual(new Set(destinations));
}

function buildReadableExportDocument(projectUrl: string): ResumeRenderDocument {
  return {
    ...resume,
    sections: [
      ...resume.sections,
      {
        id: "section_additional_skills",
        kind: "skills",
        label: "Additional Skills",
        text: null,
        bullets: [{ id: "sql", text: "SQL" }],
        entries: [],
      },
      {
        id: "section_languages",
        kind: "skills",
        label: "Languages",
        text: null,
        bullets: [
          { id: "en", text: "English — C2, fluent" },
          { id: "fr", text: "French — B2" },
        ],
        entries: [],
      },
      {
        id: "section_projects",
        kind: "projects",
        label: "Projects",
        text: null,
        bullets: [],
        entries: [
          {
            id: "project",
            title: "Demo",
            subtitle: null,
            location: projectUrl,
            dateRange: null,
            startDate: null,
            endDate: null,
            isCurrent: false,
            heading: null,
            summary: null,
            bullets: [],
          },
        ],
      },
    ],
  };
}

test("keeps the final two bullets together when a role crosses a page", async () => {
  const page = await browser.newPage({ offline: true });
  try {
    const doc = buildReadableExportDocument("https://example.test/demo");
    const section = doc.sections.at(-1)!;
    const entry = section.entries[0]!;
    const labels = ["First achievement", "Second achievement", "Third achievement", "Last achievement"];
    await page.setContent(renderResumeTemplateHtml({
      settings,
      templateId: "classic_ats",
      renderDocument: {
        ...doc,
        sections: [{
          ...section,
          entries: [{ ...entry, bullets: labels.map((text, i) => ({ id: String(i), text })) }],
        }],
      },
    }));
    // Leave space for exactly three bullets regardless of installed fonts.
    await page.addStyleTag({ content: `@media print {
      @page resume-classic { size: Letter; margin: 0.5in; }
      .page .header, .page h3, .page h4 { display: none; }
      .page .entry-block { margin: 0; padding: 0; }
      .page .resume-bullet-list { margin: 0; padding-top: 8.4in; }
      .page .resume-bullet-list li { height: 0.45in; }
    }` });
    const { pages, text } = await readPdfPage(page);
    expect(pages).toBe(2);
    expect(text).toContain(labels[1]);
    expect(text).not.toContain(labels[2]);
    const second = await readPdfPage(page, 2);
    expect(second.text).toContain(labels[2]);
    expect(second.text).toContain(labels[3]);
  } finally {
    await page.close();
  }
});

test("wraps a second word with a short last line without changing the PDF text", async () => {
  const page = await browser.newPage({ offline: true });
  const summary = "Built a payment platform for customer accounts worldwide.";
  try {
    await page.setContent(
      renderResumeTemplateHtml({
        settings,
        templateId: "classic_ats",
        renderDocument: {
          ...resume,
          sections: [
            {
              id: "section_summary",
              kind: "summary",
              label: "Summary",
              text: summary,
              bullets: [],
              entries: [],
            },
          ],
        },
      }),
    );
    // Make only the last word spill, independent of available system fonts.
    await page.locator(".section-block > p").evaluate((paragraph) => {
      const range = document.createRange();
      const text = paragraph.firstChild!;
      range.setStart(text, 0);
      range.setEnd(text, text.textContent!.lastIndexOf(" "));
      paragraph.style.width = `${range.getBoundingClientRect().width + 1}px`;
    });
    const { text } = await readPdfPage(page);
    expect(text.replace(/\s+/gu, " ")).toContain(summary);
    expect(text).toMatch(/Built [^\n]+\n[^\n ]+ .*worldwide\./u);
  } finally {
    await page.close();
  }
});

test("classic ATS gives Languages the same section gap as Education in print", async () => {
  const page = await browser.newPage();
  try {
    await page.emulateMedia({ media: "print" });
    await page.setContent(
      renderResumeTemplateHtml({
        renderDocument: {
          ...resume,
          sections: [
            ...resume.sections,
            {
              id: "section_education",
              kind: "education",
              label: "Education",
              text: null,
              bullets: [],
              entries: [
                {
                  id: "degree",
                  title: "Example College",
                  subtitle: "BSc",
                  location: null,
                  dateRange: "2018 - 2022",
                  startDate: "2018",
                  endDate: "2022",
                  isCurrent: false,
                  heading: null,
                  summary: null,
                  bullets: [],
                },
              ],
            },
            {
              id: "section_languages",
              kind: "skills",
              label: "Languages",
              text: null,
              bullets: [{ id: "en", text: "English" }],
              entries: [],
            },
          ],
        },
        settings,
        templateId: "classic_ats",
      }),
    );
    const gaps = await page.locator(".body-grid-classic").evaluate((body) => {
      const education = [...body.querySelectorAll("h3")]
        .find((heading) => heading.textContent === "Education")!
        .closest(".section-block")!;
      const languages = [...body.querySelectorAll("h3")]
        .find((heading) => heading.textContent === "Languages")!
        .closest(".section-block")!;
      const firstSection = body.firstElementChild!;
      const gap = (next: Element, previous: Element) =>
        next.getBoundingClientRect().top -
        previous.getBoundingClientRect().bottom;
      return {
        education: gap(education, firstSection),
        languages: gap(languages, education),
      };
    });
    expect(gaps.languages).toBeCloseTo(gaps.education, 0);
  } finally {
    await page.close();
  }
});

test.each(listLocalResumeTemplates().map((template) => template.id))(
  "no wrapped contact or skill line in %s starts with a separator",
  async (templateId) => {
    const lists = await wrappedLists(
      renderResumeTemplateHtml({
        renderDocument: resume,
        settings,
        templateId,
      }),
    );
    expect(lists.some((list) => list.className.includes("meta"))).toBe(true);
    for (const list of lists) {
      for (const line of list.lines) {
        // Nothing is drawn in front of the first item on any line.
        expect(isGlyph(line[0]!.before), list.className).toBe(false);
      }
      if (list.className.includes("meta")) {
        // Contact items carry no glyph at either end, so a line never ends
        // on a dangling separator either; spacing alone separates them.
        for (const item of list.lines.flat()) {
          expect(isGlyph(item.before) || isGlyph(item.after)).toBe(false);
        }
      }
    }
  },
  30_000,
);

test.each(listLocalResumeTemplates().map((template) => template.id))(
  "exports readable headings, skills and working web links in %s",
  async (templateId) => {
    const page = await browser.newPage({ offline: true });
    const projectUrl = "https://example.test/work?view=full&lang=en#demo";
    try {
      await page.setContent(
        renderResumeTemplateHtml({
          settings,
          templateId,
          renderDocument: buildReadableExportDocument(projectUrl),
        }),
      );
      const { text, links, pages } = await readPdfPage(page);
      expect(pages).toBe(1);
      expect(text.trimStart().startsWith(resume.fullName)).toBe(true);
      const contactSeparator = templateId === "technical_matrix" ? " " : " · ";
      expect(text).toMatch(
        wrappedPhrasePattern(
          [
            resume.location,
            "avery.quinn.engineering@example.test",
            "+351 210 000 000",
            "avery-quinn-portfolio.example.test",
            "github.example.test/avery-quinn-dev",
            "linkedin.example.test/in/avery-quinn-platform-0000",
          ].join(contactSeparator),
        ),
      );
      expect(text).toMatch(/^Skills$/imu);
      expect(text).toMatch(/^Projects$/imu);
      expect(text).toMatch(/^Languages$/imu);
      const expectedSkills = [...allCoreSkillTexts, "SQL"].join(", ");
      expect(text).toMatch(wrappedPhrasePattern(expectedSkills));
      expect(text).toMatch(
        wrappedPhrasePattern("English — C2, fluent · French — B2"),
      );
      expect(text).toMatch(wrappedPhrasePattern(`Demo ${projectUrl}`));
      expect(text).not.toMatch(/^[ \t]*[,·]/mu);
      const destinations = [
        projectUrl,
        ...resume.contactItems.slice(2).map((item) => item.text),
      ];
      expectClickableDestinations(links, destinations);
    } finally {
      await page.close();
    }
  },
  30_000,
);

test.each(["classic_ats", "credentials_focus"] as const)(
  "keeps ordered skills, delimiters and links intact when a skill phrase wraps in %s",
  async (templateId) => {
    const page = await browser.newPage({ offline: true });
    const projectUrl = "https://example.test/work?view=full&lang=en#demo";
    try {
      await page.setContent(
        renderResumeTemplateHtml({
          settings,
          templateId,
          renderDocument: buildReadableExportDocument(projectUrl),
        }),
      );
      // Force the wrap inside "Developer experience tooling, SQL" regardless
      // of host OS font metrics (reproducing the macOS Helvetica wrap on Windows).
      await page
        .locator(".inline-lines p")
        .first()
        .evaluate((paragraph) => {
          const target = [...paragraph.querySelectorAll("span")].find(
            (span) => span.textContent === "Developer experience tooling",
          )!;
          const textNode = target.firstChild!;
          const splitIndex = textNode.textContent!.lastIndexOf(" ");
          const fullWidth = paragraph.getBoundingClientRect().width;
          // Narrow until "tooling, SQL" wraps onto its own line below "Developer experience".
          const range = document.createRange();
          for (
            let width = Math.floor(fullWidth);
            width >= 200;
            width -= 4
          ) {
            paragraph.style.width = `${width}px`;
            range.setStart(textNode, 0);
            range.setEnd(textNode, splitIndex);
            const firstRects = range.getClientRects();
            range.setStart(textNode, splitIndex + 1);
            range.setEnd(textNode, textNode.textContent!.length);
            const secondRects = range.getClientRects();
            if (
              firstRects.length > 0 &&
              secondRects.length > 0 &&
              Math.round(secondRects[0]!.top) >
                Math.round(firstRects[firstRects.length - 1]!.top)
            ) {
              break;
            }
          }
        });
      const { text, links, pages } = await readPdfPage(page);
      expect(pages).toBe(1);
      expect(text).toMatch(/Developer experience[ \t]*\n[ \t]*tooling, SQL/u);
      const expectedSkills = [...allCoreSkillTexts, "SQL"].join(", ");
      expect(text).toMatch(wrappedPhrasePattern(expectedSkills));
      expect(text).not.toMatch(/^[ \t]*[,·]/mu);
      const destinations = [
        projectUrl,
        ...resume.contactItems.slice(2).map((item) => item.text),
      ];
      expectClickableDestinations(links, destinations);
    } finally {
      await page.close();
    }
  },
  30_000,
);

test("rejects dropped, reordered, merged, split or misdelimited words and broken links", () => {
  const expectedSkills = [...allCoreSkillTexts, "SQL"].join(", ");
  const validWrapped = [
    "TypeScript, Kubernetes, PostgreSQL, Terraform, Observability and incident response, Distributed systems",
    "design, Go, gRPC, Event-\ndriven architecture, Release engineering, Capacity planning, Developer experience",
    "tooling, SQL",
  ].join("\n");
  expect(validWrapped).toMatch(wrappedPhrasePattern(expectedSkills));
  expect(indexOfWrappedPhrase(validWrapped, expectedSkills)).toBe(0);

  const corruptions = [
    ["dropped word", validWrapped.replace("experience\ntooling", "tooling")],
    [
      "misordered skills",
      validWrapped.replace(
        "Developer experience\ntooling, SQL",
        "SQL, Developer experience\ntooling",
      ),
    ],
    ["dropped comma", validWrapped.replace("tooling, SQL", "tooling SQL")],
    ["duplicate comma", validWrapped.replace("tooling, SQL", "tooling,, SQL")],
    [
      "orphaned leading comma",
      validWrapped.replace("tooling, SQL", "tooling\n, SQL"),
    ],
    [
      "space before comma",
      validWrapped.replace("tooling, SQL", "tooling , SQL"),
    ],
    [
      "missing space after comma",
      validWrapped.replace("tooling, SQL", "tooling,SQL"),
    ],
    [
      "merged words across break",
      validWrapped.replace(
        "Developer experience\ntooling",
        "Developer experiencetooling",
      ),
    ],
    ["split word", validWrapped.replace("Developer", "De veloper")],
    [
      "blank line split",
      validWrapped.replace("experience\ntooling", "experience\n\ntooling"),
    ],
    ["dropped hyphen", validWrapped.replace("Event-\ndriven", "Event driven")],
    [
      "orphaned leading hyphen",
      validWrapped.replace("Event-\ndriven", "Event\n-driven"),
    ],
    [
      "space after hyphen on same line",
      validWrapped.replace("Event-\ndriven", "Event- driven"),
    ],
    ["extra trailing letters", `${validWrapped}ite`],
  ] as const;

  for (const [label, broken] of corruptions) {
    expect(broken, label).not.toMatch(wrappedPhrasePattern(expectedSkills));
    expect(indexOfWrappedPhrase(broken, expectedSkills), label).toBe(-1);
  }

  const destinations = [
    "https://example.test/work?view=full&lang=en#demo",
    "https://github.example.test/avery-quinn-dev",
  ] as const;
  const validLinks: PdfLinkAnnotation[] = [
    { subtype: "Link", url: destinations[0], rect: [45, 580, 260, 594] },
    { subtype: "Link", url: destinations[1], rect: [45, 680, 200, 694] },
  ];
  expectClickableDestinations(validLinks, destinations);
  expect(() =>
    expectClickableDestinations([validLinks[0]!], destinations),
  ).toThrow();
  expect(() =>
    expectClickableDestinations(
      [
        ...validLinks,
        {
          subtype: "Link",
          url: "https://wrong.example.test/",
          rect: [10, 10, 20, 20],
        },
      ],
      destinations,
    ),
  ).toThrow();
  expect(() =>
    expectClickableDestinations(
      [
        validLinks[0]!,
        { subtype: "Link", url: destinations[1], rect: [45, 680, 45, 694] },
      ],
      destinations,
    ),
  ).toThrow();
  expect(() =>
    expectClickableDestinations(
      [
        validLinks[0]!,
        { subtype: "Text", url: destinations[1], rect: [45, 680, 200, 694] },
      ],
      destinations,
    ),
  ).toThrow();
});

test.each(listLocalResumeTemplates().map((template) => template.id))(
  "keeps saved skill and role order and wraps wide headings in %s",
  async (templateId) => {
    const page = await browser.newPage({ offline: true });
    const url = `https://example.test/work/${"platform".repeat(20)}?lang=en#demo`;
    const title = "Senior Software Engineer, Data and Platform Services";
    const role = {
      id: "older",
      title,
      subtitle: "Northwind Labs",
      location: "Bristol, UK",
      dateRange: null,
      startDate: "2018-01",
      endDate: "2019-03",
      isCurrent: false,
      heading: null,
      summary: null,
      bullets: [],
    };
    const core = resume.sections[0]!;
    const renderDocument: ResumeRenderDocument = {
      ...resume,
      sections: [
        {
          ...core,
          id: "section_additional_skills",
          label: "Additional Skills",
          bullets: [{ id: "sql", text: "SQL" }],
        },
        {
          id: "section_experience",
          kind: "experience",
          label: "Experience",
          text: null,
          bullets: [],
          entries: [
            role,
            {
              ...role,
              id: "newer",
              title: "Engineering Manager",
              startDate: "2020-01",
              endDate: "2021-03",
            },
          ],
        },
        core,
        {
          id: "section_projects",
          kind: "projects",
          label: "Projects",
          text: null,
          bullets: [],
          entries: [
            {
              ...role,
              id: "project",
              title: "Ledger",
              subtitle: "Payment status dashboard",
              location: url,
              startDate: null,
              endDate: null,
            },
          ],
        },
      ],
    };
    const input = { settings, templateId, renderDocument };
    try {
      await page.setContent(
        renderResumeTemplateHtml(input, { mode: "preview" }),
      );
      const skills = page.locator(
        ".inline-lines [data-resume-target-id], .skill-pill-list li",
      );
      expect(await skills.first().getAttribute("data-resume-target-id")).toBe(
        "section:section_additional_skills:bullet:sql",
      );
      expect(await skills.nth(1).getAttribute("data-resume-target-id")).toBe(
        "section:section_skills:bullet:skill_0",
      );
      expect(
        await page
          .locator(".page")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
      await page.setContent(renderResumeTemplateHtml(input));
      const { text, links, pages } = await readPdfPage(page);
      expect(pages).toBe(1);
      const expectedSkills = ["SQL", ...allCoreSkillTexts].join(", ");
      const skillsIndex = indexOfWrappedPhrase(text, expectedSkills);
      const firstRoleIndex = indexOfWrappedPhrase(
        text,
        `${title} — Northwind Labs`,
      );
      const secondRoleIndex = indexOfWrappedPhrase(
        text,
        "Engineering Manager",
      );
      expect(skillsIndex).toBeGreaterThanOrEqual(0);
      expect(firstRoleIndex).toBeGreaterThanOrEqual(0);
      expect(secondRoleIndex).toBeGreaterThanOrEqual(0);
      // Proof Portfolio places Skills after Experience. The other templates
      // lead with Skills when these are the only three sections.
      expect(skillsIndex < firstRoleIndex).toBe(
        templateId !== "project_showcase",
      );
      expect(firstRoleIndex).toBeLessThan(secondRoleIndex);
      expect(text).toMatch(
        wrappedPhrasePattern("Ledger — Payment status dashboard"),
      );
      expect(text.replace(/\n/gu, "")).toContain(url);
      expectClickableDestinations(links, [
        url,
        ...resume.contactItems.slice(2).map((item) => item.text),
      ]);
    } finally {
      await page.close();
    }
  },
  30_000,
);

test("the Senior Brief contact line wraps onto a second line for this header", async () => {
  const lists = await wrappedLists(
    renderResumeTemplateHtml({
      renderDocument: resume,
      settings,
      templateId: "compact_exec",
    }),
  );
  const contact = lists.find((list) =>
    list.className.includes("meta-pill-list"),
  );
  expect(contact?.lines.length).toBeGreaterThan(1);
  const skills = lists.find((list) => list.className === "skill-pill-list");
  if (skills) expect(skills.lines.length).toBeGreaterThan(0);
});

type RenderEntry = ResumeRenderDocument["sections"][number]["entries"][number];

function renderEntry(
  id: string,
  fields: Partial<RenderEntry> & { bulletTexts?: string[] },
): RenderEntry {
  const { bulletTexts = [], ...rest } = fields;
  return {
    id,
    title: null,
    subtitle: null,
    location: null,
    dateRange: null,
    startDate: null,
    endDate: null,
    isCurrent: false,
    heading: null,
    summary: null,
    ...rest,
    bullets: bulletTexts.map((text, index) => ({ id: `${id}_${index}`, text })),
  };
}

/** Every section a template places, so every rule a template draws appears. */
const fullResume: ResumeRenderDocument = {
  ...resume,
  sections: [
    {
      id: "section_summary",
      kind: "summary",
      label: "Summary",
      text: "Platform engineer who keeps payment systems reliable while teams ship weekly.",
      bullets: [],
      entries: [],
    },
    ...resume.sections,
    {
      id: "section_additional_skills",
      kind: "skills",
      label: "Additional Skills",
      text: null,
      bullets: [{ id: "sql", text: "SQL" }],
      entries: [],
    },
    {
      id: "section_experience",
      kind: "experience",
      label: "Experience",
      text: null,
      bullets: [],
      entries: [
        renderEntry("role_1", {
          title: "Senior Platform Engineer",
          subtitle: "Northwind Labs",
          dateRange: "2021 – Present",
          summary: "Own the payments platform and its on-call rotation.",
          bulletTexts: ["Cut p95 latency by 60%.", "Led the Kafka migration."],
        }),
        renderEntry("role_2", {
          title: "Platform Engineer",
          subtitle: "Contoso",
          dateRange: "2017 – 2021",
          bulletTexts: ["Built the deploy pipeline.", "Ran incident reviews."],
        }),
      ],
    },
    {
      id: "section_projects",
      kind: "projects",
      label: "Projects",
      text: null,
      bullets: [],
      entries: [
        renderEntry("project_1", {
          title: "typed-outbox",
          bulletTexts: ["Transactional outbox library."],
        }),
        renderEntry("project_2", {
          title: "Status board",
          bulletTexts: ["Incident status page."],
        }),
      ],
    },
    {
      id: "section_education",
      kind: "education",
      label: "Education",
      text: null,
      bullets: [],
      entries: [
        renderEntry("degree_1", { title: "B.S. Computer Science", dateRange: "2013" }),
        renderEntry("degree_2", { title: "Exchange semester", dateRange: "2012" }),
      ],
    },
    {
      id: "section_certifications",
      kind: "certifications",
      label: "Certifications",
      text: null,
      bullets: [],
      entries: [
        renderEntry("cert_1", { title: "CKAD", dateRange: "2022" }),
        renderEntry("cert_2", { title: "AWS Solutions Architect", dateRange: "2021" }),
      ],
    },
    {
      id: "section_languages",
      kind: "skills",
      label: "Languages",
      text: null,
      bullets: [
        { id: "en", text: "English" },
        { id: "pt", text: "Portuguese" },
      ],
      entries: [],
    },
  ],
};

/**
 * Horizontal rules drawn less than 0.2in apart with no text between them,
 * which print as a doubled line.
 */
function findStackedRules() {
  const rules: Array<{ y: number; left: number; right: number; name: string }> = [];
  const drawn = (style: CSSStyleDeclaration, side: "Top" | "Bottom") =>
    parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
    !["none", "hidden"].includes(
      style.getPropertyValue(`border-${side.toLowerCase()}-style`),
    );
  for (const element of document.querySelectorAll<HTMLElement>(".page *")) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 40) continue;
    const style = getComputedStyle(element);
    const name = `${element.tagName.toLowerCase()}.${[...element.classList].join(".")}`;
    if (drawn(style, "Top")) rules.push({ y: rect.top, left: rect.left, right: rect.right, name: `${name}:top` });
    if (drawn(style, "Bottom")) rules.push({ y: rect.bottom, left: rect.left, right: rect.right, name: `${name}:bottom` });
  }
  const textRects: DOMRect[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent?.trim()) continue;
    range.selectNodeContents(walker.currentNode);
    textRects.push(...range.getClientRects());
  }
  rules.sort((a, b) => a.y - b.y);
  const stacked: string[] = [];
  rules.forEach((upper, index) => {
    for (const lower of rules.slice(index + 1)) {
      const gap = lower.y - upper.y;
      if (gap > 0.2 * 96) break;
      if (gap < 1.5) continue;
      const left = Math.max(upper.left, lower.left);
      const right = Math.min(upper.right, lower.right);
      const shorter = Math.min(upper.right - upper.left, lower.right - lower.left);
      if (right - left < shorter * 0.6) continue;
      const textBetween = textRects.some(
        (rect) =>
          rect.bottom > upper.y + 1 &&
          rect.top < lower.y - 1 &&
          rect.right > left &&
          rect.left < right,
      );
      if (!textBetween) stacked.push(`${upper.name} / ${lower.name}`);
    }
  });
  return stacked;
}

// Wave G PDF QA: the header, clusters, sections, headings and entries each
// drew their own rule, so Longform printed four hairlines under its header
// and most templates showed doubled lines between sections.
test("draws one rule at each section boundary in every template", async () => {
  const page = await browser.newPage();
  try {
    await page.emulateMedia({ media: "print" });
    for (const { id: templateId } of listLocalResumeTemplates()) {
      await page.setContent(
        renderResumeTemplateHtml({ renderDocument: fullResume, settings, templateId }),
      );
      expect({ templateId, stacked: await page.evaluate(findStackedRules) }).toEqual({
        templateId,
        stacked: [],
      });
    }
  } finally {
    await page.close();
  }
}, 30_000);

// Wave G PDF QA: Chromium prints a grid as one box. With the skills and
// inline lines still grids in print, a Proof Portfolio skills section printed
// its heading alone at the bottom of page one and its skills on page two.
test("lays out skills and inline lines as breakable blocks in print", async () => {
  const page = await browser.newPage();
  try {
    await page.emulateMedia({ media: "print" });
    for (const { id: templateId } of listLocalResumeTemplates()) {
      await page.setContent(
        renderResumeTemplateHtml({ renderDocument: fullResume, settings, templateId }),
      );
      const displays = await page.evaluate(() =>
        [...document.querySelectorAll(".skill-groups, .skill-group, .inline-lines")].map(
          (element) => getComputedStyle(element).display,
        ),
      );
      expect(displays.length).toBeGreaterThan(0);
      expect({ templateId, displays: [...new Set(displays)] }).toEqual({
        templateId,
        displays: ["block"],
      });
    }
  } finally {
    await page.close();
  }
});

// Wave G PDF QA: a box split across pages fills the rest of page one, so the
// timeline and project rules drawn on the entry ran on into the margin below
// the last line of a role that continued on page two.
test.each(["modern_split", "career_pivot", "project_showcase"] as const)(
  "%s draws entry rules beside the lines so they end with the text",
  async (templateId) => {
    const page = await browser.newPage();
    try {
      await page.emulateMedia({ media: "print" });
      await page.setContent(
        renderResumeTemplateHtml({ renderDocument: fullResume, settings, templateId }),
      );
      const entries = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            ":is(.section-timeline, .section-project-accent) .entry-block",
          ),
        ].map((entry) => {
          const lines = [
            ...entry.querySelectorAll<HTMLElement>(
              ":scope > :not(ul), :scope > .resume-bullet-list > li",
            ),
          ];
          return {
            entryRule: getComputedStyle(entry).borderLeftWidth,
            lineRules: lines.map((line) => getComputedStyle(line).borderLeftWidth),
            ruleLefts: [
              ...new Set(lines.map((line) => Math.round(line.getBoundingClientRect().left))),
            ],
            gaps: lines
              .slice(1)
              .map((line, index) =>
                Math.round(
                  line.getBoundingClientRect().top -
                    lines[index]!.getBoundingClientRect().bottom,
                ),
              ),
          };
        }),
      );
      expect(entries.length).toBeGreaterThan(1);
      for (const entry of entries) {
        expect(entry.entryRule).toBe("0px");
        expect(entry.lineRules.every((width) => width !== "0px")).toBe(true);
        // One straight, unbroken rule down the entry.
        expect(entry.ruleLefts).toHaveLength(1);
        expect(entry.gaps.every((gap) => gap === 0)).toBe(true);
      }
    } finally {
      await page.close();
    }
  },
);

async function readLetterPdf(html: string, style?: string) {
  const page = await browser.newPage({ offline: true });
  try {
    await page.setContent(html);
    if (style) await page.addStyleTag({ content: style });
    const pdf = await getDocument({
      data: new Uint8Array(await page.pdf({ preferCSSPageSize: true })),
      useWorkerFetch: false,
      isEvalSupported: false,
    }).promise;
    try {
      const pages = [];
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const current = await pdf.getPage(number);
        const { width } = current.getViewport({ scale: 1 });
        const items = (await current.getTextContent()).items.flatMap((item) =>
          "str" in item && item.str.trim() ? [item] : [],
        );
        pages.push({
          width,
          text: items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join(""),
          rightEdge: Math.max(
            ...items.map((item) => Number(item.transform[4]) + item.width),
          ),
          fontSizes: [
            ...new Set(
              items.map(
                (item) => Math.round(Math.abs(Number(item.transform[0])) * 10) / 10,
              ),
            ),
          ],
        });
      }
      return pages;
    } finally {
      await pdf.destroy();
    }
  } finally {
    await page.close();
  }
}

// Wave G PDF QA: a web address longer than the line ran past the margin and
// Chromium shrank the whole letter to fit it, cutting off that line.
test("a letter wraps a long web address inside its margins at full size", async () => {
  const url =
    "https://portfolio.example.test/Infrastrukturautomatisierungsarchitekturentscheidungsdokumentationsverzeichnis2024AbschlussberichtVersionFinal";
  const pages = await readLetterPdf(
    renderCoverLetterHtml(
      `Dear Hiring Team,\n\nThe full report is at ${url} for review.\n\nKind regards,\nAvery Quinn`,
      "Avery Quinn",
    ),
  );
  expect(pages).toHaveLength(1);
  const [letter] = pages;
  const rightMargin = (20 / 25.4) * 72;
  expect(letter!.rightEdge).toBeLessThanOrEqual(letter!.width - rightMargin + 1);
  expect(letter!.fontSizes).toEqual([11.5]);
  expect(letter!.text.replace(/\s+/gu, "")).toContain(url);
});

// Wave G PDF QA: a letter a few lines over one page printed its sign-off alone
// on page two.
test("a letter never prints its sign-off alone on the last page", async () => {
  const body = Array.from({ length: 6 }, (_, index) => `Paragraph ${index + 1}.`);
  const pages = await readLetterPdf(
    renderCoverLetterHtml(
      ["Dear Hiring Team,", ...body, "Kind regards,\nAvery Quinn"].join("\n\n"),
      "Avery Quinn",
    ),
    // Fixed, unsplittable paragraphs leave room for everything but the
    // sign-off on page one, whatever the installed fonts.
    `p:not(:last-child) { height: 1.12in; break-inside: avoid; }`,
  );
  expect(pages).toHaveLength(2);
  expect(pages[1]!.text).toContain("Paragraph 6.");
  expect(pages[1]!.text).toContain("Kind regards,");
});
