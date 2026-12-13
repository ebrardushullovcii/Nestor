import type {
  JobFinderSettings,
  ResumeRenderDocument,
} from "@nestor/contracts";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";

import { listLocalResumeTemplates } from "./job-finder-resume-catalog";
import { renderResumeTemplateHtml } from "./job-finder-resume-renderer";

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

async function readFirstPage(page: Page) {
  const pdf = await getDocument({
    data: new Uint8Array(await page.pdf({ preferCSSPageSize: true })),
    useWorkerFetch: false,
    isEvalSupported: false,
  }).promise;
  try {
    const first = await pdf.getPage(1);
    const text = (await first.getTextContent()).items
      .map((item) =>
        "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
      )
      .join("");
    const links: unknown[] = await first.getAnnotations();
    return { text, links, pages: pdf.numPages };
  } finally {
    await pdf.destroy();
  }
}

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
    const { text } = await readFirstPage(page);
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
          renderDocument: {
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
          },
        }),
      );
      const { text, links } = await readFirstPage(page);
      expect(text.trimStart().startsWith(resume.fullName)).toBe(true);
      expect(text).toMatch(/^Languages$/imu);
      expect(text).toMatch(/Developer experience tooling,\s+SQL/u);
      expect(text).toContain("English — C2, fluent · French — B2");
      const destinations = [
        projectUrl,
        ...resume.contactItems.slice(2).map((item) => item.text),
      ];
      expect(links).toHaveLength(destinations.length);
      for (const url of destinations) {
        expect(links).toContainEqual(expect.objectContaining({ url }));
      }
    } finally {
      await page.close();
    }
  },
  30_000,
);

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
      const { text, links, pages } = await readFirstPage(page);
      expect(pages).toBe(1);
      expect(text).toMatch(/SQL,\s+TypeScript/u);
      // Proof Portfolio places Skills after Experience. The other templates
      // lead with Skills when these are the only three sections.
      expect(text.indexOf("SQL,") < text.indexOf(title)).toBe(
        templateId !== "project_showcase",
      );
      expect(text).toContain(`${title} — Northwind Labs`);
      expect(text.indexOf(title)).toBeLessThan(
        text.indexOf("Engineering Manager"),
      );
      expect(text).toContain("Ledger — Payment status dashboard");
      expect(text.replace(/\s/gu, "")).toContain(url);
      expect(links).toContainEqual(expect.objectContaining({ url }));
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
