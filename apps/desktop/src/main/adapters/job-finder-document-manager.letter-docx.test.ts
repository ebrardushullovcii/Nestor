import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import JSZip from "jszip";
import type { Browser, Page } from "playwright";
import { afterAll, describe, expect, test, vi } from "vitest";

import { createLocalJobFinderDocumentManager } from "./job-finder-document-manager";
import {
  configurePdfJsWorker,
  ensurePdfJsRuntimePolyfills,
} from "./resume-document/shared";

/**
 * Electron's hidden print window, stood in by headless Chromium.
 *
 * The letter goes through the real renderLetterArtifact path: the real
 * letter HTML, written to disk, loaded from a file URL and printed with the
 * same options Electron's printToPDF receives. Only the window is swapped.
 */
const printer = vi.hoisted(() => ({
  browser: null as Promise<Browser> | null,
  windows: 0,
}));

vi.mock("electron", async () => {
  const { chromium } = await import("playwright");
  class BrowserWindow {
    private destroyed = false;
    private readonly page: Promise<Page>;
    constructor() {
      printer.windows += 1;
      printer.browser ??= chromium.launch({ headless: true });
      this.page = printer.browser.then((browser) => browser.newPage());
    }
    async loadFile(filePath: string) {
      await (await this.page).goto(pathToFileURL(filePath).href);
    }
    readonly webContents = {
      executeJavaScript: async (code: string) =>
        (await this.page).evaluate(code),
      printToPDF: async (options: {
        printBackground?: boolean;
        pageSize?: "Letter" | "A4";
        preferCSSPageSize?: boolean;
      }) =>
        Buffer.from(
          await (
            await this.page
          ).pdf({
            format: options.pageSize ?? "Letter",
            printBackground: options.printBackground ?? false,
            preferCSSPageSize: options.preferCSSPageSize ?? false,
            margin: { top: "0", bottom: "0", left: "0", right: "0" },
          }),
        ),
    };
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      void this.page.then((page) => page.close());
    }
  }
  return { BrowserWindow };
});

afterAll(async () => {
  await (await printer.browser)?.close();
});

async function pdfText(bytes: Uint8Array): Promise<{
  pages: number;
  text: string;
}> {
  ensurePdfJsRuntimePolyfills();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  configurePdfJsWorker(pdfjs);
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  }).promise;
  try {
    const parts: string[] = [];
    for (let index = 1; index <= document.numPages; index += 1) {
      const content = await (await document.getPage(index)).getTextContent();
      for (const item of content.items)
        if ("str" in item) parts.push(item.str);
    }
    return {
      pages: document.numPages,
      text: parts.join(" ").replace(/\s+/gu, " "),
    };
  } finally {
    await document.destroy();
  }
}

describe("application document DOCX rendering", () => {
  test("writes a valid Word package containing the generated text", async () => {
    const outputDirectory = await mkdtemp(
      path.join(tmpdir(), "nestor-letter-docx-"),
    );
    const manager = createLocalJobFinderDocumentManager({ outputDirectory });
    const result = await manager.renderLetterArtifact!({
      text: "Dear hiring team,\n\nI build safe & useful workflow tools.",
      job: {
        id: "job_docx",
        title: "Platform Engineer",
        company: "Northwind Tools",
      } as never,
      profile: { fullName: "Alex Vanguard" } as never,
      settings: {} as never,
      fileType: "docx",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fileName).toMatch(/\.docx$/u);
    expect(result.mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    const bytes = await readFile(result.storagePath);
    expect([...bytes.subarray(0, 2)]).toEqual([0x50, 0x4b]);
    const zip = await JSZip.loadAsync(bytes);
    const documentXml = await zip.file("word/document.xml")!.async("string");
    expect(documentXml).toContain("Dear hiring team");
    expect(documentXml).toContain("safe &amp; useful workflow tools");
  });
});

test("renders the approved resume's identity, sections and entries as a Word resume", async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), "nestor-resume-docx-"),
  );
  const manager = createLocalJobFinderDocumentManager({ outputDirectory });
  const result = await manager.renderResumeDocxArtifact!({
    profile: { fullName: "Jamie Synthetic" } as never,
    renderDocument: {
      fullName: "Jamie Synthetic",
      headline: "Engineer",
      location: "Berlin",
      contactItems: [{ field: "email", text: "jamie@example.test" }],
      sections: [
        {
          id: "experience",
          kind: "experience",
          label: "Experience",
          text: "Approved words & facts",
          bullets: [],
          entries: [
            {
              id: "role",
              title: "Engineer",
              subtitle: "Synthetic Tools",
              location: "Remote",
              dateRange: "2020–2026",
              startDate: null,
              endDate: null,
              isCurrent: true,
              heading: null,
              summary: "Built interfaces",
              bullets: [{ id: "one", text: "Kept the approved claim." }],
            },
          ],
        },
      ],
    },
  });
  expect(result).toMatchObject({
    ok: true,
    fileName: "jamie-synthetic-resume.docx",
  });
  if (!result.ok) return;
  const bytes = await readFile(result.storagePath);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  for (const part of [
    "Jamie Synthetic",
    "jamie@example.test",
    "Approved words &amp; facts",
    "Synthetic Tools",
    "2020–2026",
    "Kept the approved claim.",
  ])
    expect(xml).toContain(part);
});

test("Word copies of the same approved text keep identical bytes across attempts", async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), "nestor-stable-docx-"),
  );
  const manager = createLocalJobFinderDocumentManager({ outputDirectory });
  const input = {
    profile: { fullName: "Jamie Synthetic" } as never,
    renderDocument: {
      fullName: "Jamie Synthetic",
      headline: null,
      location: null,
      contactItems: [],
      sections: [],
    },
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-11-06T00:00:00Z"));
    const first = await manager.renderResumeDocxArtifact!(input);
    vi.setSystemTime(new Date("2026-11-06T01:00:00Z"));
    const second = await manager.renderResumeDocxArtifact!(input);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.sha256).toBe(first.sha256);
    expect(await readFile(second.storagePath)).toEqual(
      await readFile(first.storagePath),
    );
  } finally {
    vi.useRealTimers();
  }
});

test("Word resume emits structured entry header once without duplicating heading, and falls back to heading when title and subtitle are empty", async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), "nestor-resume-docx-heading-"),
  );
  const manager = createLocalJobFinderDocumentManager({ outputDirectory });
  const result = await manager.renderResumeDocxArtifact!({
    profile: { fullName: "Jamie Synthetic" } as never,
    renderDocument: {
      fullName: "Jamie Synthetic",
      headline: "Staff Engineer",
      location: "Berlin",
      contactItems: [{ field: "email", text: "jamie@example.test" }],
      sections: [
        {
          id: "experience",
          kind: "experience",
          label: "Experience",
          text: null,
          bullets: [],
          entries: [
            {
              id: "role-structured",
              title: "Senior Engineer",
              subtitle: "Northwind Tools",
              location: "Remote",
              dateRange: "2022–2026",
              startDate: "2022",
              endDate: null,
              isCurrent: true,
              heading: "Senior Engineer — Northwind Tools · Remote · 2022–2026",
              summary: "Led workflow architecture.",
              bullets: [{ id: "b1", text: "Shipped reliable releases." }],
            },
            {
              id: "role-heading-only",
              title: null,
              subtitle: "   ",
              location: "Berlin",
              dateRange: "2019–2021",
              startDate: null,
              endDate: null,
              isCurrent: false,
              heading: "Independent Consultant · Berlin · 2019–2021",
              summary: null,
              bullets: [],
            },
          ],
        },
      ],
    },
  });

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const bytes = await readFile(result.storagePath);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  expect(xml).toContain(
    "Senior Engineer | Northwind Tools | Remote | 2022–2026",
  );
  expect(xml).not.toContain(
    "Senior Engineer — Northwind Tools · Remote · 2022–2026",
  );
  expect(xml.match(/Northwind Tools/gu)).toHaveLength(1);
  expect(xml).toContain("Independent Consultant · Berlin · 2019–2021");
});

test("Word resume uses renderDocument identity name and explicit PDF stem fileName instead of renamed profile", async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), "nestor-resume-docx-identity-"),
  );
  const manager = createLocalJobFinderDocumentManager({ outputDirectory });
  const fromIdentity = await manager.renderResumeDocxArtifact!({
    profile: { fullName: "Jamie Newname" } as never,
    renderDocument: {
      fullName: "Jamie Oldname",
      headline: "Staff Engineer",
      location: "Berlin",
      contactItems: [{ field: "email", text: "old@example.test" }],
      sections: [],
    },
  });
  expect(fromIdentity).toMatchObject({
    ok: true,
    fileName: "jamie-oldname-resume.docx",
  });

  const fromExplicitFileName = await manager.renderResumeDocxArtifact!({
    profile: { fullName: "Jamie Newname" } as never,
    fileName: "../nested/original-source-16.docx",
    renderDocument: {
      fullName: "",
      headline: null,
      location: null,
      contactItems: [],
      sections: [
        {
          id: "original",
          kind: "summary",
          label: "",
          text: "ORIGINAL_V1_BODY",
          bullets: [],
          entries: [],
        },
      ],
    },
  });
  expect(fromExplicitFileName).toMatchObject({
    ok: true,
    fileName: "original-source-16.docx",
  });
});

test("retainResumeDocxArtifact writes byte-identical immutable Word copies in unique folders", async () => {
  const outputDirectory = await mkdtemp(
    path.join(tmpdir(), "nestor-retain-docx-"),
  );
  const manager = createLocalJobFinderDocumentManager({ outputDirectory });
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    "<w:document><w:body><w:p><w:r><w:t>ORIGINAL_DOCX_RAW_BYTES_MARKER</w:t></w:r></w:p></w:body></w:document>",
  );
  const rawBytes = await zip.generateAsync({ type: "nodebuffer" });

  const first = await manager.retainResumeDocxArtifact!({
    fileName: "original-source-17.docx",
    bytes: rawBytes,
  });
  const second = await manager.retainResumeDocxArtifact!({
    fileName: "original-source-17.docx",
    bytes: rawBytes,
  });

  expect(first.ok && second.ok).toBe(true);
  if (!first.ok || !second.ok) return;
  expect(first.fileName).toBe("original-source-17.docx");
  expect(first.storagePath).not.toBe(second.storagePath);
  expect(first.sha256).toBe(second.sha256);
  expect(await readFile(first.storagePath)).toEqual(rawBytes);
  expect(await readFile(second.storagePath)).toEqual(rawBytes);
});

describe("application letter PDF rendering", () => {
  const NURSE_LETTER = [
    "Dear Riverside Medical Center Hiring Team,",
    "Six years on a 24-bed cardiac step-down unit at St. Brigid Hospital taught me to catch a patient's decline before the monitor does. Your night-shift charge role asks for exactly that judgment.",
    "At St. Brigid I precepted eleven new graduate nurses and led the unit's move to bedside shift report, which cut handover omissions on our audits.",
    "I would like to bring that steadiness to Riverside's cardiac floor.",
    "Sincerely,\nJordan Avery-Lee",
  ].join("\n\n");

  test("prints the letter to a real PDF under an employer-facing name, with the SHA-256 of the exact bytes written", async () => {
    const outputDirectory = await mkdtemp(
      path.join(tmpdir(), "nestor-letter-pdf-"),
    );
    const manager = createLocalJobFinderDocumentManager({ outputDirectory });
    const job = {
      id: "job_7f3a9c21_riverside",
      title: "Charge Nurse, Cardiac Step-Down (Nights)",
      company: "Riverside Medical Center",
    } as never;
    const profile = { fullName: "Jordan Avery-Lee" } as never;

    const asked = await manager.renderLetterArtifact!({
      text: NURSE_LETTER,
      job,
      profile,
      settings: {} as never,
      fileType: "pdf",
    });
    // A form that did not name a type still gets the PDF.
    const unspecified = await manager.renderLetterArtifact!({
      text: NURSE_LETTER,
      job,
      profile,
      settings: {} as never,
      fileType: null,
    });

    for (const result of [asked, unspecified]) {
      expect(result).toMatchObject({
        ok: true,
        fileName: "jordan-avery-lee-cover-letter.pdf",
        mimeType: "application/pdf",
      });
      if (!result.ok) return;
      // What the employer sees carries no storage ids, timestamps or job ids.
      expect(result.fileName).not.toMatch(/\d{6,}|job_|[0-9a-f]{8}-/u);
      expect(path.basename(result.storagePath)).toBe(result.fileName);
      expect(path.dirname(path.dirname(result.storagePath))).toBe(
        outputDirectory,
      );
      // The HTML used to print is gone; only the letter remains.
      expect(await readdir(path.dirname(result.storagePath))).toEqual([
        result.fileName,
      ]);

      const bytes = await readFile(result.storagePath);
      expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        result.sha256,
      );
      const printed = await pdfText(bytes);
      expect(printed.pages).toBe(1);
      for (const words of [
        "Dear Riverside Medical Center Hiring Team,",
        "cardiac step-down unit at St. Brigid Hospital",
        "bedside shift report",
        "Jordan Avery-Lee",
      ])
        expect(printed.text).toContain(words);
    }
    // Two letters for the same person never overwrite each other.
    if (asked.ok && unspecified.ok)
      expect(asked.storagePath).not.toBe(unspecified.storagePath);
    expect(printer.windows).toBe(2);
  }, 60_000);

  test("a letter with no saved name is still a plain cover-letter file", async () => {
    const outputDirectory = await mkdtemp(
      path.join(tmpdir(), "nestor-letter-pdf-noname-"),
    );
    const manager = createLocalJobFinderDocumentManager({ outputDirectory });
    const result = await manager.renderLetterArtifact!({
      text: "Dear Hiring Team,\n\nI keep the books balanced.\n\nKind regards",
      job: { id: "job_x", title: "Bookkeeper", company: "Acme" } as never,
      profile: { fullName: null } as never,
      settings: {} as never,
      fileType: "pdf",
    });
    expect(result).toMatchObject({ ok: true, fileName: "cover-letter.pdf" });
  }, 60_000);
});
