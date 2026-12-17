import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ResumeRenderDocument } from "@nestor/contracts";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildResumeDocxBuffer,
  writeResumeDocxFile,
} from "./resume-docx-export";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function createResumeFixture(): ResumeRenderDocument {
  return {
    fullName: "Taylor Morgan",
    headline: "Principal Systems Architect — Cloud & AI",
    location: "San Francisco, CA",
    contactItems: [
      { field: "email", text: "taylor@example.test" },
      { field: "phone", text: "+1 415 555 0199" },
      { field: "linkedinUrl", text: "https://linkedin.com/in/taylor-morgan" },
      { field: "githubUrl", text: "https://github.com/taylor-morgan" },
    ],
    sections: [
      {
        id: "summary",
        kind: "summary",
        label: "Summary",
        text: "Architecting R&D pipelines with <10ms latency & \"zero\" corruption.\u0000\u0007\u001b",
        bullets: [],
        entries: [],
      },
      {
        id: "experience",
        kind: "experience",
        label: "Experience",
        text: null,
        bullets: [],
        entries: [
          {
            id: "exp_1",
            title: "Principal Engineer",
            subtitle: "Helios Labs",
            location: "San Francisco, CA",
            dateRange: "Mar 2021 – Present",
            startDate: "2021-03",
            endDate: null,
            isCurrent: true,
            heading: "Principal Engineer — Helios Labs",
            summary: "Led core storage & inference systems.",
            bullets: [
              {
                id: "b_1",
                text: "Cut p99 query latency from 420ms to 38ms across 40+ services.",
              },
              {
                id: "b_2",
                text: "Mentored 12 engineers on Rust, TypeScript & distributed tracing.",
              },
            ],
          },
        ],
      },
      {
        id: "projects",
        kind: "projects",
        label: "Projects",
        text: null,
        bullets: [],
        entries: [
          {
            id: "proj_1",
            title: "DocxForge",
            subtitle: "Open-source OOXML toolkit",
            location: null,
            dateRange: "2025",
            startDate: "2025",
            endDate: "2025",
            isCurrent: false,
            heading: null,
            summary: "Zero-dependency WordprocessingML serializer.",
            bullets: [
              { id: "pb_1", text: "Validated against Word & Google Docs." },
            ],
          },
        ],
      },
      {
        id: "education",
        kind: "education",
        label: "Education",
        text: null,
        bullets: [],
        entries: [
          {
            id: "edu_1",
            title: "B.S. Computer Science",
            subtitle: "UC Berkeley",
            location: "Berkeley, CA",
            dateRange: "2013 – 2017",
            startDate: "2013",
            endDate: "2017",
            isCurrent: false,
            heading: null,
            summary: null,
            bullets: [],
          },
        ],
      },
      {
        id: "skills",
        kind: "skills",
        label: "Skills",
        text: null,
        bullets: [
          { id: "s_1", text: "TypeScript" },
          { id: "s_2", text: "Rust" },
          { id: "s_3", text: "PostgreSQL" },
        ],
        entries: [],
      },
      {
        id: "certifications",
        kind: "certifications",
        label: "Certifications",
        text: null,
        bullets: [
          {
            id: "c_1",
            text: "CKA — Certified Kubernetes Administrator",
          },
        ],
        entries: [],
      },
    ],
  };
}

describe("resume-docx-export", () => {
  it("writes a valid unzippable OOXML .docx with escaped XML and all resume sections", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-docx-export-"));
    tempDirs.push(dir);
    const outputPath = path.join(dir, "nested", "Resume - Principal Engineer - Helios Labs.docx");

    const writtenPath = await writeResumeDocxFile(
      createResumeFixture(),
      outputPath,
    );
    expect(writtenPath).toBe(outputPath);

    const bytes = await readFile(outputPath);
    // ZIP local file header signature ("PK\x03\x04").
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const zip = await JSZip.loadAsync(bytes);
    const contentTypes = await zip.file("[Content_Types].xml")?.async("string");
    const rootRels = await zip.file("_rels/.rels")?.async("string");
    const docRels = await zip
      .file("word/_rels/document.xml.rels")
      ?.async("string");
    const stylesXml = await zip.file("word/styles.xml")?.async("string");
    const numberingXml = await zip.file("word/numbering.xml")?.async("string");
    const documentXml = await zip.file("word/document.xml")?.async("string");

    expect(contentTypes).toContain("/word/document.xml");
    expect(contentTypes).toContain("/word/styles.xml");
    expect(contentTypes).toContain("/word/numbering.xml");
    expect(rootRels).toContain('Target="word/document.xml"');
    expect(docRels).toContain('Target="styles.xml"');
    expect(docRels).toContain('Target="numbering.xml"');
    expect(docRels).toContain("https://linkedin.com/in/taylor-morgan");
    expect(stylesXml).toContain('w:styleId="ResumeName"');
    expect(stylesXml).toContain('w:styleId="ResumeSectionHeading"');
    expect(numberingXml).toContain('w:numFmt w:val="bullet"');

    // Escaped XML special characters & stripped control bytes.
    expect(documentXml).toContain(
      "Architecting R&amp;D pipelines with &lt;10ms latency &amp; &quot;zero&quot; corruption.",
    );
    expect(documentXml).not.toContain("\u0000");
    expect(documentXml).not.toContain("\u0007");
    expect(documentXml).not.toContain("\u001b");

    // All resume content sections present.
    expect(documentXml).toContain("Taylor Morgan");
    expect(documentXml).toContain("Principal Systems Architect — Cloud &amp; AI");
    expect(documentXml).toContain("taylor@example.test");
    expect(documentXml).toContain("+1 415 555 0199");
    expect(documentXml).toContain("linkedin.com/in/taylor-morgan");
    expect(documentXml).toContain("github.com/taylor-morgan");
    expect(documentXml).toContain("Principal Engineer");
    expect(documentXml).toContain("Helios Labs");
    expect(documentXml).toContain("San Francisco, CA · Mar 2021 – Present");
    expect(documentXml).toContain(
      "Cut p99 query latency from 420ms to 38ms across 40+ services.",
    );
    expect(documentXml).toContain("DocxForge");
    expect(documentXml).toContain("B.S. Computer Science");
    expect(documentXml).toContain("UC Berkeley");
    expect(documentXml).toContain("TypeScript, Rust, PostgreSQL");
    expect(documentXml).toContain("CKA — Certified Kubernetes Administrator");
  });

  it("produces deterministic bytes across identical exports", async () => {
    const fixture = createResumeFixture();
    const first = await buildResumeDocxBuffer(fixture);
    const second = await buildResumeDocxBuffer(fixture);
    expect(first.equals(second)).toBe(true);
  });

  it("loads jszip lazily rather than via a top-level static import", async () => {
    const modulePath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "resume-docx-export.ts",
    );
    const source = await readFile(modulePath, "utf8");
    expect(source).not.toMatch(/^\s*import\s+.*["']jszip["']/mu);
    expect(source).toContain('await import("jszip")');
  });
});
