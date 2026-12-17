import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { groupTextItemsIntoLines } from "./pdf-text-geometry";
import {
  extractPdfDocumentBundleWithPdfJs,
  inspectPdfLayout,
  runWithPdfJsCanvasWarningsSilenced,
} from "./pdf";
import {
  createResumeParserWorkerRequest,
  extractResumeDocument,
} from "../resume-document";
import { runResumeParserSidecar } from "../resume-document-sidecar";

// A synthetic two-page PDF: page one is full; page two has one line at y.
function pdf(
  y: number,
  firstPage = "BT /F1 12 Tf 45 55 Td (Full first page) Tj ET\n",
  font = "Helvetica",
  rotation = 0,
) {
  const stream = (text: string) =>
    `<< /Length ${text.length} >>\nstream\n${text}endstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    `<< /Type /Page /Parent 2 0 R /Rotate ${rotation} /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>`,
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
// Probe through the desktop's launcher so packaged sidecars and configured
// module paths work the same way here as they do in the app.
async function hasSidecarLayout(): Promise<boolean> {
  const dir = await mkdtemp(path.join(tmpdir(), "resume-layout-probe-"));
  try {
    const file = path.join(dir, "probe.pdf");
    await writeFile(file, pdf(660));
    const response = await runResumeParserSidecar(
      createResumeParserWorkerRequest(file),
    );
    if (response.primaryParserKind === "local_pdf_layout") return true;
    if (
      response.warnings.some((warning) =>
        warning.startsWith("pdfplumber is unavailable"),
      ) ||
      response.errorMessage?.includes("ENOENT") ||
      response.errorMessage?.includes("sidecar script not found")
    )
      return false;
    throw new Error(
      `PDF layout sidecar probe failed: ${response.errorMessage ?? response.warnings.join(" ")}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const hasPdfLayout = await hasSidecarLayout();
const python =
  process.env.NESTOR_RESUME_PARSER_PYTHON?.trim() ||
  (process.platform === "win32" ? "py" : "python3");
const pythonArgs = python.toLowerCase() === "py" ? ["-3"] : [];
const hasSourcePython =
  spawnSync(python, [...pythonArgs, "--version"], { windowsHide: true })
    .status === 0;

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
    parser === "local_pdf_layout" && !hasPdfLayout,
  );

  async function parseRows(stream: string, rotation = 0) {
    const dir = await mkdtemp(path.join(tmpdir(), "resume-rows-"));
    try {
      const file = path.join(dir, "rows.pdf");
      await writeFile(file, pdf(660, stream, "Courier", rotation));
      return await parse(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function firstPage(stream: string, rotation = 0) {
    return (await parseRows(stream, rotation)).blocks.filter(
      (block) => block.pageNumber === 1,
    );
  }

  const localResume =
    process.env.NESTOR_TEST_LOCAL_RESUME_PDF ||
    path.join(personas, "../../local/Resume.pdf");
  test.skipIf(
    !existsSync(localResume) ||
      (parser === "local_pdf_layout" && !hasPdfLayout),
  )("keeps the local resume in printed row order", async () => {
    const { blocks } = await parse(localResume);
    for (const number of [1, 3]) {
      const tops = blocks
        .filter((b) => b.pageNumber === number && b.bbox)
        .map((b) => b.bbox!.top);
      expect(tops.length).toBeGreaterThan(10);
      expect(tops.every((top, i) => !i || top >= tops[i - 1]! - 3)).toBe(true);
    }
    expect(
      blocks.filter((b) => b.pageNumber === 1 && b.sectionHint === "experience")
        .length,
    ).toBeGreaterThan(5);
    expect(
      blocks.filter((b) => b.pageNumber === 3 && b.sectionHint === "education")
        .length,
    ).toBeGreaterThan(1);
  });

  layoutTest(
    "keeps bullets, pills, tabular cells and equal-width labels in their physical rows",
    async () => {
      const rows: [number, number, string][] = [
        [40, 750, "Work Experience"],
        [40, 725, "ACME CORP"],
        [400, 725.1, "2021 - 2024"],
        [40, 710, "LONDON, UK"],
        [40, 695, "-"],
        [64, 695, "Built reports"],
        [40, 680, "\\267"],
        [86, 680, "Reviewed the design"],
        [40, 655, "Design Lead"],
        [400, 655.1, "2018 - 2021"],
        [40, 640, "JAN 2018 - DEC 2021"],
        [40, 627, "ACME CORP"],
        [40, 610, "Technical Skills"],
        [40, 590, "SQL"],
        [75, 590, "AWS"],
        [110, 590, "Typing"],
        [40, 570, "Design"],
        [200, 570, "Research"],
        [375, 570, "Testing"],
        [40, 550, "AWS"],
        [200, 550, "SQL"],
        [375, 550, "Excel"],
        [40, 510, "Education and Training"],
        [40, 490, "City College"],
        [400, 490.1, "Boston"],
      ];
      const blocks = await firstPage(
        rows
          .map(([x, y, s]) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET\n`)
          .join(""),
      );
      expect(blocks.map((b) => b.text)).toEqual([
        "Work Experience",
        "ACME CORP 2021 - 2024",
        "LONDON, UK",
        "- Built reports",
        "• Reviewed the design",
        "Design Lead 2018 - 2021",
        "JAN 2018 - DEC 2021",
        "ACME CORP",
        "Technical Skills",
        "SQL AWS Typing",
        "Design Research Testing",
        "AWS SQL Excel",
        "Education and Training",
        "City College Boston",
      ]);
      expect(
        blocks.filter((b) => b.kind === "heading").map((b) => b.text),
      ).toEqual([
        "Work Experience",
        "Technical Skills",
        "Education and Training",
      ]);
      expect(blocks.map((b) => b.sectionHint)).toEqual([
        ...Array<string>(8).fill("experience"),
        ...Array<string>(4).fill("skills"),
        "education",
        "education",
      ]);
    },
  );

  layoutTest(
    "retains punctuation-led roles and inline terms in blocks, pages and full text",
    async () => {
      const rows = [
        "Experience",
        "Lead - North Studio",
        "Shipped a .NET service.",
        ".NET Architect - River Labs",
        "Cut latency by .5 seconds.",
      ];
      const stream = rows
        .map((text, i) => `BT /F1 10 Tf 40 ${750 - i * 16} Td (${text}) Tj ET\n`)
        .join("");
      const bundle = await parseRows(stream);
      expect(bundle.blocks.map((block) => block.text)).toEqual([
        ...rows,
        "Last page content",
      ]);
      expect(bundle.pages[0]?.text).toBe(rows.join("\n"));
      expect(bundle.fullText).toBe(
        [...rows, "", "Last page content"].join("\n"),
      );
    },
  );

  layoutTest(
    "rejoins a single role and its right-aligned location on a page",
    async () => {
      const blocks = await firstPage(
        "BT /F1 10 Tf 410 710.1 Td (LONDON, UK) Tj ET\n" +
          "BT /F1 10 Tf 40 710 Td (Design Lead) Tj ET\n",
      );
      expect(blocks.map((block) => block.text)).toEqual([
        "Design Lead LONDON, UK",
      ]);
    },
  );

  layoutTest.each([90, 270])(
    "orders upright text in a %i-degree page viewport",
    async (rotation) => {
      const line = (y: number, text: string) => {
        const matrix =
          rotation === 90 ? `0 1 -1 0 ${y} 700` : `0 -1 1 0 ${612 - y} 92`;
        return `BT /F1 10 Tf ${matrix} Tm (${text}) Tj ET\n`;
      };
      const [heading, school] = await firstPage(
        line(180, "Harbor College") + line(150, "Education"),
        rotation,
      );
      expect([heading?.text, school?.text]).toEqual([
        "Education",
        "Harbor College",
      ]);
      expect(school?.sectionHint).toBe("education");
      expect(school?.bbox?.left).toBeCloseTo(700);
      expect(school?.bbox?.top).toBeGreaterThan(heading!.bbox!.top);
      expect(school?.bbox?.height).toBeCloseTo(10);
    },
  );

  if (parser === "pdfjs_text")
    test.each([90, 270])(
      "retains reading order and display boxes when the page text itself is sideways (%i degrees)",
      async (rotation) => {
        const [heading, degree] = await firstPage(
          "BT /F1 10 Tf 55 710 Td (BA Design) Tj ET\nBT /F1 10 Tf 55 730 Td (Education) Tj ET\n",
          rotation,
        );
        expect([heading?.text, degree?.text]).toEqual([
          "Education",
          "BA Design",
        ]);
        expect(degree?.bbox).toEqual(
          rotation === 90
            ? { left: 710, top: 55, width: 10, height: 54 }
            : { left: 72, top: 503, width: 10, height: 54 },
        );
      },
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

  layoutTest(
    "reads synthetic international CV PDFs with backup phone, secondary email, location and EUR pay cleanly",
    async () => {
      const nadia = await parse(
        path.join(personas, "nadia-lindholm-synthetic.pdf"),
      );
      expect(nadia.fullText).toContain("Nadia Lindholm");
      expect(nadia.fullText).toContain("Copenhagen, Denmark");
      expect(nadia.fullText).toContain("nadia.lindholm@example.test");
      expect(nadia.fullText).toContain("nadia.alt@example.test");
      expect(nadia.fullText).toContain("+45 31 55 01 42");
      expect(nadia.fullText).toContain("+49 170 555 0198");
      expect(nadia.fullText).toContain("EUR 85,000");

      const marta = await parse(
        path.join(personas, "marta-kovalenko-inference-synthetic.pdf"),
      );
      expect(marta.fullText).toContain("Marta Kovalenko");
      expect(marta.fullText).toContain("Berlin, Germany");
      expect(marta.fullText).toContain("+49 30 5550 1842");
      expect(marta.fullText).toContain("+48 500 555 014");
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

test("PDF.js respects word gaps before punctuation-led terms in separate runs", () => {
  const run = (x: number, str: string) => ({
    str,
    transform: [10, 0, 0, 10, x, 750],
    width: str.length * 6,
  });
  const lines = groupTextItemsIntoLines(
    [run(40, "Used"), run(68, ".NET"), run(96, ","), run(106, "SQL")],
    { convertToViewportPoint: (x, y) => [x, 792 - y] },
  );
  expect(lines.map((line) => line.text)).toEqual(["Used .NET, SQL"]);
});

test("PDF.js keeps readable text with missing, negative and non-finite metrics", () => {
  const transform = (y: number) => [10, 0, 0, 10, 42, y];
  const lines = groupTextItemsIntoLines(
    [
      { str: "Missing", transform: transform(750) },
      { str: "Zero", transform: transform(730), width: -10, height: 0 },
      {
        str: "Invalid",
        transform: transform(710),
        width: Infinity,
        height: NaN,
      },
      { str: "Lost position", transform: transform(NaN) },
    ],
    { convertToViewportPoint: (x, y) => [x, 792 - y] },
  );
  expect(lines.map((line) => line.text)).toEqual([
    "Missing",
    "Zero",
    "Invalid",
    "Lost position",
  ]);
  expect(lines.map((line) => line.bbox)).toEqual([
    ...[32, 52, 72].map((top) => ({ left: 42, top, width: 0, height: 10 })),
    null,
  ]);
});

test.skipIf(!hasSourcePython)(
  "the sidecar serializes decimal and degenerate rectangles as finite geometry",
  () => {
    const sidecar = fileURLToPath(
      new URL("../scripts/resume_parser_sidecar.py", import.meta.url),
    );
    const probe = `
from decimal import Decimal
from types import ModuleType, SimpleNamespace
from unittest.mock import patch
import json, runpy, sys
parser = runpy.run_path(sys.argv[1])
def word(text, x):
    return dict(text=text, x0=Decimal(x), x1=Decimal(x), top=4, bottom=3, height=0, upright=True)
rows = [[word("one", "7.25"), word("two", "16.25")], [word("unknown", "NaN")]]
page = SimpleNamespace(extract_text_lines=lambda **kw: [{"chars": row} for row in rows])
utils = ModuleType("pdfplumber.utils")
utils.extract_words = lambda chars, **kw: chars
with patch.dict(sys.modules, {"pdfplumber.utils": utils}):
    print(json.dumps([parser["pdf_layout_lines"](page),
        [parser["pdf_page_dimension"](v) for v in [Decimal("520.5"), 0, -2, None, float("inf")]]], allow_nan=False))
`;
    const result = spawnSync(python, [...pythonArgs, "-c", probe, sidecar], {
      encoding: "utf8",
      windowsHide: true,
    });
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual([
      [
        { text: "one two", bbox: { left: 7.25, top: 4, width: 9, height: 0 } },
        { text: "unknown", bbox: null },
      ],
      [520.5, null, null, null, null],
    ]);
  },
);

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
