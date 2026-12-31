import type { ResumeRenderDocument } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { buildResumeDocxParts } from "./resume-docx";
import { escapeXml, stripInvalidXmlChars } from "./resume-docx-paragraphs";

function fullResumeDocument(): ResumeRenderDocument {
  return {
    fullName: "Alex Rivera & Co.",
    headline: "Staff Full-Stack Engineer <Platform & AI>",
    location: "Berlin, Germany",
    contactItems: [
      { field: "email", text: "alex@example.test" },
      { field: "phone", text: "+49 30 5550100" },
      { field: "linkedinUrl", text: "https://www.linkedin.com/in/alex-rivera/" },
      { field: "githubUrl", text: "https://github.com/alex-rivera" },
      { field: "portfolioUrl", text: "https://alex.example.test/work?a=1&b=2" },
    ],
    sections: [
      {
        id: "section_summary",
        kind: "summary",
        label: "Summary",
        text: "Distributed systems engineer building resilient web & desktop tools.\u0000\u0007\u001b",
        bullets: [],
        entries: [],
      },
      {
        id: "section_experience",
        kind: "experience",
        label: "Experience",
        text: null,
        bullets: [],
        entries: [
          {
            id: "exp_1",
            title: "Staff Software Engineer",
            subtitle: "Northstar R&D",
            location: "Remote",
            dateRange: "Jan 2022 – Present",
            startDate: "2022-01",
            endDate: null,
            isCurrent: true,
            heading: "Staff Software Engineer — Northstar R&D",
            summary: "Owned the core TypeScript & Electron runtime.",
            bullets: [
              {
                id: "b_1",
                text: "• Reduced build latency by 45% across <monorepo> packages.",
              },
              {
                id: "b_2",
                text: "Shipped \"zero-downtime\" migrations for 120k workspaces.",
              },
            ],
          },
          {
            id: "exp_2",
            title: "Senior Engineer",
            subtitle: "Signal Works",
            location: "Munich",
            dateRange: null,
            startDate: "2019",
            endDate: "2021",
            isCurrent: false,
            heading: null,
            summary: null,
            bullets: [
              {
                id: "b_3",
                text: "Designed GraphQL & REST APIs for B2B analytics.",
              },
            ],
          },
        ],
      },
      {
        id: "section_projects",
        kind: "projects",
        label: "Projects",
        text: null,
        bullets: [],
        entries: [
          {
            id: "proj_1",
            title: "Nestor Open CLI",
            subtitle: "Creator",
            location: null,
            dateRange: "2025",
            startDate: "2025",
            endDate: "2025",
            isCurrent: false,
            heading: null,
            summary: "Local-first document pipeline with OOXML output.",
            bullets: [
              { id: "pb_1", text: "Adopted by 2,500+ developers." },
            ],
          },
        ],
      },
      {
        id: "section_education",
        kind: "education",
        label: "Education",
        text: null,
        bullets: [],
        entries: [
          {
            id: "edu_1",
            title: "M.Sc. Computer Science",
            subtitle: "Technical University of Munich",
            location: "Munich",
            dateRange: "2017 – 2019",
            startDate: "2017",
            endDate: "2019",
            isCurrent: false,
            heading: null,
            summary: "Focus on Distributed Systems & Compilers.",
            bullets: [],
          },
        ],
      },
      {
        id: "section_skills",
        kind: "skills",
        label: "Skills",
        text: null,
        bullets: [
          { id: "sk_1", text: "Languages: TypeScript, Rust, SQL" },
          { id: "sk_2", text: "Systems: Node.js, Electron, SQLite" },
        ],
        entries: [],
      },
      {
        id: "section_certifications",
        kind: "certifications",
        label: "Certifications",
        text: null,
        bullets: [
          {
            id: "cert_1",
            text: "AWS Certified Solutions Architect — Associate",
          },
        ],
        entries: [],
      },
      {
        id: "section_keywords",
        kind: "keywords",
        label: "Languages",
        text: null,
        bullets: [
          { id: "lang_1", text: "English (Fluent)" },
          { id: "lang_2", text: "German (Professional)" },
        ],
        entries: [],
      },
    ],
  };
}

describe("resume-docx pure OOXML builder", () => {
  it("strips invalid XML 1.0 control characters and lone surrogates while keeping valid Unicode", () => {
    const dirty = "Hello\u0000\u0007\u0008\u000b\u000c\u001b\u007f\ufffe\uffff World\t\n\uD800Bad\uDC00Good🚀";
    expect(stripInvalidXmlChars(dirty)).toBe("Hello World\t\nBadGood🚀");
  });

  it("escapes XML special characters and strips invalid control bytes", () => {
    expect(escapeXml(`R&D <tag> "quoted" 'single'\u0000`)).toBe(
      "R&amp;D &lt;tag&gt; &quot;quoted&quot; &apos;single&apos;",
    );
  });

  it("builds complete, properly structured OOXML parts for every resume section", () => {
    const parts = buildResumeDocxParts(fullResumeDocument());

    expect(Object.keys(parts).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "word/_rels/document.xml.rels",
      "word/document.xml",
      "word/numbering.xml",
      "word/styles.xml",
    ]);

    expect(parts["[Content_Types].xml"]).toContain("/word/document.xml");
    expect(parts["[Content_Types].xml"]).toContain("/word/styles.xml");
    expect(parts["[Content_Types].xml"]).toContain("/word/numbering.xml");
    expect(parts["_rels/.rels"]).toContain('Target="word/document.xml"');
    expect(parts["word/styles.xml"]).toContain('w:styleId="ResumeSectionHeading"');
    expect(parts["word/styles.xml"]).toContain('w:styleId="ResumeBullet"');
    expect(parts["word/styles.xml"]).toContain("<w:bottom ");
    expect(parts["word/numbering.xml"]).toContain('w:numFmt w:val="bullet"');

    const rels = parts["word/_rels/document.xml.rels"];
    expect(rels).toContain('Target="styles.xml"');
    expect(rels).toContain('Target="numbering.xml"');
    expect(rels).toContain(
      'Target="https://www.linkedin.com/in/alex-rivera/" TargetMode="External"',
    );
    expect(rels).toContain(
      'Target="https://github.com/alex-rivera" TargetMode="External"',
    );
    expect(rels).toContain(
      'Target="https://alex.example.test/work?a=1&amp;b=2" TargetMode="External"',
    );

    const doc = parts["word/document.xml"];
    // Header & contacts
    expect(doc).toContain("Alex Rivera &amp; Co.");
    expect(doc).toContain("Staff Full-Stack Engineer &lt;Platform &amp; AI&gt;");
    expect(doc).toContain("Berlin, Germany");
    expect(doc).toContain("alex@example.test");
    expect(doc).toContain("+49 30 5550100");
    expect(doc).toContain("linkedin.com/in/alex-rivera");
    expect(doc).toContain("github.com/alex-rivera");
    expect(doc).toContain('<w:hyperlink r:id="rId3">');

    // Summary (control chars stripped)
    expect(doc).toContain(
      "Distributed systems engineer building resilient web &amp; desktop tools.",
    );
    expect(doc).not.toContain("\u0000");
    expect(doc).not.toContain("\u0007");
    expect(doc).not.toContain("\u001b");

    // Experience, Projects, Education, Skills, Certifications, Languages
    expect(doc).toContain("Staff Software Engineer");
    expect(doc).toContain("Northstar R&amp;D");
    expect(doc).toContain("Remote · Jan 2022 – Present");
    expect(doc).toContain("Munich · 2019 – 2021");
    expect(doc).toContain(
      "Reduced build latency by 45% across &lt;monorepo&gt; packages.",
    );
    expect(doc).not.toContain("• Reduced build latency");
    expect(doc).toContain(
      "Shipped &quot;zero-downtime&quot; migrations for 120k workspaces.",
    );
    expect(doc).toContain("Nestor Open CLI");
    expect(doc).toContain("M.Sc. Computer Science");
    expect(doc).toContain("Technical University of Munich");
    expect(doc).toContain("Languages: ");
    expect(doc).toContain("TypeScript, Rust, SQL");
    expect(doc).toContain("AWS Certified Solutions Architect — Associate");
    expect(doc).toContain("English (Fluent), German (Professional)");
    expect(doc).toContain('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  });

  it("produces a valid body paragraph even when the resume document is empty", () => {
    const parts = buildResumeDocxParts({
      fullName: "",
      headline: null,
      location: null,
      contactItems: [],
      sections: [],
    });

    expect(parts["word/document.xml"]).toContain("<w:body><w:p/><w:sectPr>");
  });

  it("renders project status inline in the project header meta instead of as an orphaned summary line", () => {
    const doc = fullResumeDocument();
    const projectSection = doc.sections.find(
      (section) => section.kind === "projects",
    )!;
    projectSection.entries.push({
      id: "proj_status",
      title: "Anime Tracker",
      subtitle: "Creator",
      location: null,
      dateRange: null,
      startDate: null,
      endDate: null,
      isCurrent: false,
      heading: null,
      summary: "Cross-platform schedule tracker.\nLive on the web\nSkills used: Expo.",
      bullets: [{ id: "pb_2", text: "Built real-time release alerts." }],
    });

    const xml = buildResumeDocxParts(doc)["word/document.xml"];
    expect(xml).toContain(
      '<w:pStyle w:val="ResumeEntryHeader"/>',
    );
    expect(xml).toContain("Anime Tracker");
    expect(xml).toContain("Live on the web");
    expect(xml).not.toContain("Cross-platform schedule tracker.<w:br/>Live on the web");
  });
});
