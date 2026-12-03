import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import {
  extractPdfDocumentBundleWithPdfJs,
  inspectPdfLayout,
  runWithPdfJsCanvasWarningsSilenced,
} from "./pdf";
import {
  createResumeParserWorkerRequest,
  extractResumeDocument,
} from "../resume-document";

// A synthetic two-page PDF: page one is full; page two has one line at y.
function pdf(
  y: number,
  firstPage = "BT /F1 12 Tf 45 55 Td (Full first page) Tj ET\n",
  font = "Helvetica",
) {
  const stream = (text: string) =>
    `<< /Length ${text.length} >>\nstream\n${text}endstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    `<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`,
    stream(firstPage),
    stream(`BT /F1 12 Tf 45 ${y} Td (Last page content) Tj ET\n`),
  ];
  let text = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = text.length;
  text += `xref\n0 8\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return text;
}

const personas = fileURLToPath(
  new URL(
    "../../../../test-fixtures/job-finder/resume-import-personas/",
    import.meta.url,
  ),
);
const python =
  process.env.NESTOR_RESUME_PARSER_PYTHON ||
  (process.platform === "win32" ? "py" : "python3");
const hasPdfPlumber =
  spawnSync(
    python,
    [...(python === "py" ? ["-3"] : []), "-c", "import pdfplumber"],
    { windowsHide: true },
  ).status === 0;

describe.each(["pdfjs_text", "local_pdf_layout"] as const)("%s", (parser) => {
  const parse = async (file: string) => {
    const input = {
      bundleId: "layout-test",
      runId: "layout-run",
      sourceResumeId: "layout-source",
    };
    if (parser === "pdfjs_text")
      return extractPdfDocumentBundleWithPdfJs(
        file,
        input,
        createResumeParserWorkerRequest(file),
      );
    const { bundle } = await extractResumeDocument(file, input);
    expect(bundle.primaryParserKind).toBe("local_pdf_layout");
    return bundle;
  };
  // The Python executor is optional in a source checkout. The embedded
  // executor always runs the same real PDFs and column regressions.
  const layoutTest = test.skipIf(
    parser === "local_pdf_layout" && !hasPdfPlumber,
  );

  layoutTest.each([
    [
      "priya-raman.pdf",
      "Raman Studio",
      "Penny Bank",
      "CareLoop Health",
      "Product strategy",
      "BA (Hons) Graphic Communication Design, Central Saint Martins, 2015",
    ],
    [
      "dev-castellano.pdf",
      "Lattice Pay",
      "Corvid Logistics",
      "Brightwater Labs",
      "Go, Java, Python, Kotlin",
      "B.S. Computer Science, Texas A&M University, 2014",
    ],
  ])(
    "preserves the three roles, skills list and compact education in %s",
    async (file, first, second, third, skills, degree) => {
      const bundle = await parse(path.join(personas, file));
      const blocks = bundle.blocks;
      expect(bundle.quality?.blockCount).toBe(blocks.length);
      const experience = blocks
        .filter((b) => b.sectionHint === "experience")
        .map((b) => b.text)
        .join("\n");
      for (const role of [first, second, third])
        expect(experience).toContain(role);
      expect(experience).not.toContain(skills);
      expect(experience).not.toContain(degree);
      expect(blocks.find((b) => b.text.startsWith(skills))).toMatchObject({
        sectionHint: "skills",
      });
      const education = blocks.filter((b) => b.sectionHint === "education");
      expect(education.map((b) => b.text)).toEqual(["EDUCATION", degree]);
      expect(education[1]!.readingOrder).toBe(education[0]!.readingOrder + 1);
      expect(education[1]!.bbox?.top).toBeGreaterThan(education[0]!.bbox!.top);
      expect(bundle.fullText).toBe(blocks.map((b) => b.text).join("\n"));
      if (file === "priya-raman.pdf") {
        expect(
          blocks.find((b) => b.text.includes("Raman Studio"))?.text,
        ).toContain("2023 – Present");
        expect(
          blocks.find((b) => b.text.includes("Penny Bank"))?.text,
        ).toContain("2019 – 2023");
        expect(experience).toMatch(
          /Raman Studio, London\s+2023 – Present\s+Redesigned onboarding/,
        );
        expect(experience).toMatch(
          /Penny Bank, London\s+2019 – 2023\s+Led design/,
        );
      }
      if (
        file === "dev-castellano.pdf" &&
        bundle.primaryParserKind === "local_pdf_layout"
      ) {
        expect(bundle.fullText).toContain("03/2021");
        expect(bundle.fullText).toContain("github.com/dev-castellano-example");
      }
    },
  );

  layoutTest.each([false, true])(
    "reads each column through its own headings (sidebar on left: %s)",
    async (sidebarOnLeft) => {
      const main = sidebarOnLeft ? 325 : 42;
      const side = sidebarOnLeft ? 42 : 325;
      const content: [number, number, string][] = [
        [
          42,
          746,
          "A spanning header naming the designer and describing their professional background",
        ],
        [main, 705, "EXPERIENCE"],
        [side, 705, "SKILLS"],
        [main, 685, "Designer at Northwind"],
        [side, 685, "Product strategy, user research"],
        [main, 667, "Delivered a new checkout."],
        [side, 661, "Figma and prototyping"],
        [main, 641, "Engineer at West Studio"],
        [side, 641, "EDUCATION"],
        [main, 618, "Reduced payment errors."],
        [side, 618, "BA in Graphic Design"],
        [main, 600, "Mentored three designers."],
        [side, 598, "Hill College"],
        [side, 582, "2017"],
        [
          42,
          547,
          "References and further information are available from the employers and the college.",
        ],
      ];
      const stream = content
        .map(([x, y, s]) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET\n`)
        .join("");
      const dir = await mkdtemp(path.join(tmpdir(), "resume-columns-"));
      try {
        const file = path.join(dir, "sidebar.pdf");
        await writeFile(file, pdf(660, stream));
        const bundle = await parse(file);
        const page = bundle.blocks.filter((b) => b.pageNumber === 1);
        const column = (x: number) =>
          content
            .slice(1, -1)
            .filter(([left]) => left === x)
            .map(([, , text]) => text);
        const expected = [
          content[0]![2],
          ...column(42),
          ...column(325),
          content.at(-1)![2],
        ];
        expect(page.map((b) => b.text)).toEqual(expected);
        expect(page.map((b) => b.readingOrder)).toEqual(
          expected.map((_, i) => i),
        );
        expect(bundle.pages[0]!.text).toBe(expected.join("\n"));
        expect(
          page.filter((b) => b.sectionHint === "experience").map((b) => b.text),
        ).toEqual(column(main));
        expect(
          page.filter((b) => b.sectionHint === "education").map((b) => b.text),
        ).toEqual(column(side).slice(3));
        expect(
          page.filter((b) => b.sectionHint === "skills").map((b) => b.text),
        ).toEqual(column(side).slice(0, 3));
        expect(bundle.fullText).toContain(
          `${expected.join("\n")}\n\nLast page content`,
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  layoutTest(
    "keeps columns separated when the PDF encodes the gutter as spaces in one text run",
    async () => {
      const rows = [
        ["Experience", "Education"],
        ["Editor at Bay Press", "BA in Literature"],
        ["Edited three books.", "Harbor College"],
      ];
      const stream = rows
        .map(
          ([left, right], index) =>
            `BT /F1 10 Tf 42 ${700 - index * 18} Td (${left!.padEnd(42)}${right}) Tj ET\n`,
        )
        .join("");
      const dir = await mkdtemp(path.join(tmpdir(), "resume-gutter-"));
      try {
        const file = path.join(dir, "padded.pdf");
        await writeFile(file, pdf(660, stream, "Courier"));
        const { blocks } = await parse(file);
        expect(
          blocks
            .filter((b) => b.sectionHint === "experience")
            .map((b) => b.text),
        ).toEqual(rows.map((r) => r[0]));
        expect(
          blocks
            .filter((b) => b.sectionHint === "education")
            .map((b) => b.text),
        ).toEqual(rows.map((r) => r[1]));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});

test("measures the printed last page rather than the first or a word estimate", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "resume-layout-"));
  try {
    const file = path.join(dir, "synthetic.pdf");
    await writeFile(file, pdf(660));
    const sparse = await inspectPdfLayout(file);
    expect(sparse.pageCount).toBe(2);
    expect(sparse.lastPageFillRatio).toBeLessThan(0.2);
    await writeFile(file, pdf(300));
    expect((await inspectPdfLayout(file)).lastPageFillRatio).toBeGreaterThan(
      0.6,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("silences pdfjs-dist optional canvas polyfill warnings without hiding unrelated warnings", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await runWithPdfJsCanvasWarningsSilenced(() => {
      console.warn(
        'Warning: Cannot load "@napi-rs/canvas" package: "Error: Cannot find module".',
      );
      console.warn(
        "Warning: Cannot polyfill `ImageData`, rendering may be broken.",
      );
      console.warn(
        "Warning: Cannot polyfill `Path2D`, rendering may be broken.",
      );
      console.warn(
        "Warning: Cannot polyfill `DOMMatrix`, rendering may be broken.",
      );
      console.warn("Unrelated warning that should stay visible");
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      "Unrelated warning that should stay visible",
    );
  } finally {
    warnSpy.mockRestore();
  }
});
