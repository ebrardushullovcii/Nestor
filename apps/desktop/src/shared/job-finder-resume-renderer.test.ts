import type {
  JobFinderSettings,
  ResumeRenderDocument,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { listLocalResumeTemplates } from "./job-finder-resume-catalog";
import {
  renderCoverLetterHtml,
  renderResumeTemplateHtml,
  sanitizeSegment,
} from "./job-finder-resume-renderer";

const settings = {
  fontPreset: "inter_requisite",
} as JobFinderSettings;

const document: ResumeRenderDocument = {
  fullName: "Alex Morgan",
  headline: "Frontend Engineer",
  location: "Portland, Oregon",
  contactItems: [{ field: "email", text: "alex.morgan@example.test" }],
  sections: [
    {
      id: "section_summary",
      kind: "summary",
      label: "Summary",
      text: "Frontend engineer with 16 years building accessible web applications.",
      bullets: [],
      entries: [],
    },
    {
      id: "section_skills",
      kind: "skills",
      label: "Core Skills",
      text: null,
      bullets: [
        { id: "skill_1", text: "TypeScript" },
        { id: "skill_2", text: "SQL" },
      ],
      entries: [],
    },
    {
      id: "section_additional_skills",
      kind: "skills",
      label: "Additional Skills",
      text: null,
      bullets: [{ id: "skill_3", text: "Figma" }],
      entries: [],
    },
    {
      id: "section_experience",
      kind: "experience",
      label: "Experience",
      text: null,
      bullets: [],
      entries: [],
    },
  ],
};

describe("ATS resume rendering", () => {
  it.each(listLocalResumeTemplates().map((template) => template.id))(
    "respects a manual order, including separated skill groups, in %s preview and PDF",
    (templateId) => {
      const renderDocument = structuredClone(document);
      renderDocument.sectionOrder = "manual";
      const [summary, core, additional, experience] = renderDocument.sections;
      experience!.text = "Worked on mobile products.";
      renderDocument.sections = [experience!, additional!, summary!, core!];
      for (const mode of ["preview", "export"] as const) {
        const html = renderResumeTemplateHtml(
          { renderDocument, settings, templateId },
          { mode },
        );
        const positions = [
          "Worked on mobile products",
          "Figma",
          "Frontend engineer with",
          "TypeScript",
        ].map((text) => html.indexOf(text));
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        expect(html.split("Worked on mobile products")).toHaveLength(2);
      }
    },
  );

  it.each([
    "feb. 2018 - jul. 2019",
    "nov. 2021 – actualidad",
    "2024年4月〜現在",
  ])("keeps the supplied display dates %s", (dateRange) => {
    const localized = structuredClone(document);
    localized.sections[3]!.entries.push({
      id: "role",
      title: "Developer",
      subtitle: null,
      location: null,
      dateRange,
      startDate: "2021-11",
      endDate: null,
      isCurrent: true,
      heading: null,
      summary: null,
      bullets: [],
    });
    for (const mode of ["preview", "export"] as const) {
      const html = renderResumeTemplateHtml(
        { renderDocument: localized, settings, templateId: "classic_ats" },
        { mode },
      );
      expect(html).toContain(`>${dateRange}</span>`);
    }
  });

  it("keeps web addresses editable and only links published web destinations in exports", () => {
    const input = {
      settings,
      templateId: "classic_ats" as const,
      renderDocument: {
        ...document,
        contactItems: [
          {
            field: "portfolioUrl" as const,
            text: "https://www.example.test/work/",
          },
          {
            field: "additionalLinks" as const,
            text: "http://example.test/?a=1&b=2",
          },
          { field: "additionalLinks" as const, text: "javascript:alert(1)" },
        ],
      },
    };
    const html = renderResumeTemplateHtml(input);
    expect(html).toContain(
      '<a href="https://www.example.test/work/">example.test/work</a>',
    );
    expect(html).toContain(
      '<a href="http://example.test/?a=1&amp;b=2">example.test/?a=1&amp;b=2</a>',
    );
    expect(html).toContain(">javascript:alert(1)</span>");
    expect(html).not.toContain('href="javascript:');
    for (const mode of ["catalog", "preview"] as const) {
      const framed = renderResumeTemplateHtml(input, { mode });
      expect(framed).not.toContain("<a ");
      expect(framed).toContain(">example.test/work</span>");
      if (mode === "preview") expect(framed).toContain("identity:portfolioUrl");
    }
  });

  it("renders skills as a plain list without the app's Core/Additional labels", () => {
    const html = renderResumeTemplateHtml({
      renderDocument: document,
      settings,
      templateId: "classic_ats",
    });
    expect(html).toContain("TypeScript");
    expect(html).toContain("SQL");
    expect(html).toContain("Figma");
    expect(html).toContain("<h3>Skills</h3>");
    expect(html).not.toContain("Core:");
    expect(html).not.toContain("Additional:");
  });
});

it.each(["classic_ats", "modern_split", "technical_matrix"] as const)(
  "keeps translated skill and language labels in %s",
  (templateId) => {
    const translated = structuredClone(document);
    translated.sections[1]!.id = "section_core_skills";
    translated.sections[1]!.label = "Kernkompetenzen";
    translated.sections[1]!.bullets = [{ id: "bi", text: "Power BI" }];
    translated.sections[2]!.label = "Weitere Kenntnisse";
    translated.sections.push({
      id: "section_languages",
      kind: "skills",
      label: "Sprachen",
      text: null,
      bullets: [{ id: "de", text: "Deutsch — C2" }],
      entries: [],
    });
    translated.sections.push({
      id: "custom_skills",
      kind: "skills",
      label: "Werkzeuge",
      text: null,
      bullets: [{ id: "excel", text: "Excel" }],
      entries: [],
    });
    const html = renderResumeTemplateHtml({
      renderDocument: translated,
      settings,
      templateId,
    });
    expect(html).toContain("<h3>Kernkompetenzen</h3>");
    expect(html).toContain("<h3>Sprachen</h3>");
    expect(html).not.toContain("<h3>Skills</h3>");
    expect(html).not.toContain("Power BI.");
    expect(html).not.toContain("Excel.");
    expect(html).not.toContain("Deutsch — C2.");
    translated.sections = translated.sections.filter(
      (section) => section.id !== "section_core_skills",
    );
    const additionalOnly = renderResumeTemplateHtml({
      renderDocument: translated,
      settings,
      templateId,
    });
    expect(additionalOnly).toContain("<h3>Weitere Kenntnisse</h3>");
    expect(additionalOnly).not.toContain("Additional Skills");
  },
);

// R7: every resume printed "Shipped · v1.8.0 Skills used: …" as one bullet.
it.each(listLocalResumeTemplates().map((template) => template.id))(
  "puts a project's status and its skills on separate lines in %s",
  (templateId) => {
    const project = (
      summary: string,
      bullets: Array<{ id: string; text: string }> = [],
    ): ResumeRenderDocument["sections"][number]["entries"][number] => ({
      id: `project_${bullets.length}`,
      title: "Clip Tool",
      subtitle: null,
      location: null,
      dateRange: null,
      startDate: null,
      endDate: null,
      isCurrent: false,
      heading: null,
      summary,
      bullets,
    });
    const withProjects = structuredClone(document);
    withProjects.sections.push({
      id: "section_projects",
      kind: "projects",
      label: "Projects",
      text: null,
      bullets: [],
      entries: [
        // A long description reads as bullets.
        project(
          "A free game-clipping app.\nA rolling buffer keeps the last two minutes.\nShipped · v1.8.0\nSkills used: C++, Electron.",
        ),
        // With bullets of its own, the description stays a paragraph.
        project("A schedule tracker.\nLive on the web\nSkills used: Expo.", [
          { id: "b1", text: "Built discovery" },
          { id: "b2", text: "Built watchlists" },
        ]),
      ],
    });
    const html = renderResumeTemplateHtml({
      renderDocument: withProjects,
      settings,
      templateId,
    });
    expect(html).not.toMatch(/v1\.8\.0\.? Skills used/u);
    expect(html).not.toMatch(/Live on the web\.? Skills used/u);
    expect(html).toContain(">Shipped · v1.8.0.</li>");
    expect(html).not.toContain(">Skills used: C++, Electron.</li>");
    expect(html).toContain(
      '<p class="entry-tech-stack"><span class="entry-tech-stack-label">Skills used:</span> C++, Electron</p>',
    );
    expect(html).toContain(">A schedule tracker.<br />Live on the web</p>");
    expect(html).toContain(
      '<p class="entry-tech-stack"><span class="entry-tech-stack-label">Skills used:</span> Expo</p>',
    );
  },
);

it.each(listLocalResumeTemplates().map((template) => template.id))(
  "renders unlabelled project tech stacks cleanly without a stray bullet or period in %s",
  (templateId) => {
    const withProjectStack = structuredClone(document);
    withProjectStack.sections.push({
      id: "section_projects",
      kind: "projects",
      label: "Projects",
      text: null,
      bullets: [],
      entries: [
        {
          id: "project_eval",
          title: "Eval Bench",
          subtitle: "Creator",
          location: null,
          dateRange: null,
          startDate: null,
          endDate: null,
          isCurrent: false,
          heading: null,
          summary:
            "Built an evaluation harness for prompt regression testing.\nCut manual triage time by 60%.\nTypeScript, LLM Evaluation, Node.js",
          bullets: [],
        },
      ],
    });
    const html = renderResumeTemplateHtml({
      renderDocument: withProjectStack,
      settings,
      templateId,
    });
    expect(html).not.toContain("TypeScript, LLM Evaluation, Node.js.</li>");
    expect(html).toContain(
      '<p class="entry-tech-stack">TypeScript, LLM Evaluation, Node.js</p>',
    );
  },
);

describe("modern_split layout fixes", () => {
  it("merges unlabelled core and additional skills into one skill group with no dangling comma", () => {
    const withSplitSkills = structuredClone(document);
    withSplitSkills.sections[1]!.bullets = [
      { id: "skill_1", text: "TypeScript" },
      { id: "skill_2", text: "Go" },
    ];
    withSplitSkills.sections[2]!.bullets = [
      { id: "skill_3", text: "OpenTelemetry" },
      { id: "skill_4", text: "Docker" },
    ];
    const html = renderResumeTemplateHtml(
      { renderDocument: withSplitSkills, settings, templateId: "modern_split" },
      { mode: "preview" },
    );

    const skillGroups = html.match(/<div class="skill-group"/gu) ?? [];
    expect(skillGroups).toHaveLength(1);
    const pillLists = html.match(/<ul class="skill-pill-list">/gu) ?? [];
    expect(pillLists).toHaveLength(1);
    expect(html).toContain("Go,</li>");
    expect(html).toContain("OpenTelemetry,</li>");
    expect(html).toContain("Docker</li>");
    expect(html).not.toContain("Docker,</li>");
    // Preview click targets still resolve to each skill's original section.
    expect(html).toContain('data-resume-target-id="section:section_skills:bullet:skill_2"');
    expect(html).toContain(
      'data-resume-target-id="section:section_additional_skills:bullet:skill_3"',
    );
  });

  it("suppresses colliding adjacent section borders above Experience and Education", () => {
    const html = renderResumeTemplateHtml({
      renderDocument: document,
      settings,
      templateId: "modern_split",
    });

    expect(html).toContain(
      ".theme-modern_split .section-intro-band .section-surface-block { border-bottom: 0; padding-bottom: 0.04in; }",
    );
    expect(html).toContain(
      ".theme-modern_split .section-project-spotlight + .section-cluster-supporting > .section-subtle-card:first-child { border-top: 0; padding-top: 0; }",
    );
  });
});

describe("@media print pagination and entry headers", () => {
  it("applies break-after: avoid to .entry-summary under @media print and labels entry summaries", () => {
    const withExperience = structuredClone(document);
    withExperience.sections[3]!.entries.push({
      id: "role_cxo",
      title: "Chief Experience Officer",
      subtitle: "AutomatedPros",
      location: "Remote",
      dateRange: "Jan 2023 – Present",
      startDate: "2023-01",
      endDate: null,
      isCurrent: true,
      heading:
        "Chief Experience Officer — AutomatedPros · Remote · Jan 2023 – Present",
      summary:
        "Led customer experience and onboarding workflows across product and support teams.",
      bullets: [
        { id: "b1", text: "Cut onboarding time by 35%." },
        { id: "b2", text: "Expanded enterprise retention to 94%." },
      ],
    });

    const html = renderResumeTemplateHtml({
      renderDocument: withExperience,
      settings,
      templateId: "classic_ats",
    });

    expect(html).toContain(
      '<p class="entry-summary">Led customer experience and onboarding workflows across product and support teams.</p>',
    );
    const printMediaMatch = /@media print\s*\{([\s\S]*?)\n\s*\}/u.exec(html);
    expect(printMediaMatch).not.toBeNull();
    expect(printMediaMatch![1]).toMatch(
      /\.entry-summary\s*\{[^}]*break-after:\s*avoid;\s*page-break-after:\s*avoid;/u,
    );
  });

  it("emits each entry header once when both structured fields and heading are populated", () => {
    const withExperience = structuredClone(document);
    withExperience.sections[3]!.entries.push({
      id: "role_single_header",
      title: "Chief Experience Officer",
      subtitle: "AutomatedPros",
      location: "Remote",
      dateRange: "Jan 2023 – Present",
      startDate: "2023-01",
      endDate: null,
      isCurrent: true,
      heading:
        "Chief Experience Officer — AutomatedPros · Remote · Jan 2023 – Present",
      summary: "Led product operations.",
      bullets: [{ id: "b1", text: "Shipped self-serve onboarding." }],
    });

    const html = renderResumeTemplateHtml({
      renderDocument: withExperience,
      settings,
      templateId: "classic_ats",
    });

    const bodyHtml = html.split("<body")[1] ?? "";
    expect(bodyHtml.match(/Chief Experience Officer/gu)).toHaveLength(1);
    expect(bodyHtml.match(/AutomatedPros/gu)).toHaveLength(1);
    expect(bodyHtml.match(/Jan 2023 – Present/gu)).toHaveLength(1);
    expect(bodyHtml.match(/<h4\b/gu)).toHaveLength(1);
  });
});

describe("cover letter rendering", () => {
  it("prints the letter text as escaped paragraphs with its line breaks", () => {
    const html = renderCoverLetterHtml(
      "Dear <Hiring> Team,\n\nI build & ship.\n\n\nKind regards,\nAvery Quinn",
      "Avery Quinn",
    );

    expect(html).toContain("<title>Avery Quinn — cover letter</title>");
    expect(html).toContain("<p>Dear &lt;Hiring&gt; Team,</p>");
    expect(html).toContain("<p>I build &amp; ship.</p>");
    expect(html).toContain("<p>Kind regards,<br />Avery Quinn</p>");
    expect(html.match(/<p>/gu)).toHaveLength(3);
  });

  it("wraps long addresses and keeps the sign-off with the paragraph before it", () => {
    const html = renderCoverLetterHtml("Hello", "Avery Quinn");

    expect(html).toMatch(/body \{[^}]*overflow-wrap: anywhere;/u);
    expect(html).toMatch(/p:last-child \{[^}]*break-before: avoid;/u);
    expect(html).toMatch(/p:last-child \{[^}]*break-inside: avoid;/u);
  });

  it("folds accented and European Latin letters cleanly when building employer-facing filenames", () => {
    expect(sanitizeSegment("José Núñez")).toBe("jose-nunez");
    expect(sanitizeSegment("Zoë Müller-Lüdenscheidt")).toBe(
      "zoe-muller-ludenscheidt",
    );
    expect(sanitizeSegment("Štefan Černý")).toBe("stefan-cerny");
    expect(sanitizeSegment("Łukasz Sørensen")).toBe("lukasz-sorensen");
    expect(sanitizeSegment("Großstraße")).toBe("grossstrasse");
  });
});
