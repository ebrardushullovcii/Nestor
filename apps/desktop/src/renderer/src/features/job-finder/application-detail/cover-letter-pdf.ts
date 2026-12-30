import type {
  ApplicationDetails,
  ApplicationReviewAttachment,
  ApplicationReviewCard,
} from "@nestor/contracts";

const WIN_ANSI_EXTRAS: Readonly<Record<string, number>> = {
  "\u20AC": 0x80,
  "\u2026": 0x85,
  "\u2018": 0x91,
  "\u2019": 0x92,
  "\u201C": 0x93,
  "\u201D": 0x94,
  "\u2022": 0x95,
  "\u2013": 0x96,
  "\u2014": 0x97,
};

function escapePdfWinAnsi(line: string): string {
  let out = "";
  for (const ch of line) {
    if (ch === "\\" || ch === "(" || ch === ")") {
      out += `\\${ch}`;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
      continue;
    }
    if (code === 0xa0) {
      out += " ";
      continue;
    }
    const extra = WIN_ANSI_EXTRAS[ch];
    if (extra !== undefined) {
      out += `\\${extra.toString(8).padStart(3, "0")}`;
      continue;
    }
    if (code >= 0xa1 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, "0")}`;
      continue;
    }
    const ascii = ch.normalize("NFKD").replace(/[^\x20-\x7e]/gu, "");
    if (ascii) {
      for (const fallback of ascii) {
        out +=
          fallback === "\\" || fallback === "(" || fallback === ")"
            ? `\\${fallback}`
            : fallback;
      }
    }
  }
  return out;
}

function appendFullWordLines(
  lines: string[],
  word: string,
  maxChars: number,
): string {
  let offset = 0;
  while (offset + maxChars < word.length) {
    lines.push(word.slice(offset, offset + maxChars));
    offset += maxChars;
  }
  return word.slice(offset);
}

function wrapCoverLetterLines(text: string, maxChars = 82): string[] {
  const lines: string[] = [];
  for (const rawParagraph of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const paragraph = rawParagraph.trimEnd();
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    const words = paragraph.split(/\s+/u).filter(Boolean);
    let current = "";
    for (const word of words) {
      if (current && current.length + 1 + word.length <= maxChars) {
        current = `${current} ${word}`;
        continue;
      }
      if (current) lines.push(current);
      current = appendFullWordLines(lines, word, maxChars);
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [""];
}

/**
 * Pure client-side PDF 1.4 generator for cover letters: US Letter pages,
 * WinAnsi-encoded Type1 Helvetica, word-wrapped paragraphs, and exact xref
 * byte offsets. Never requires Node or Electron primitives in the renderer.
 */
export function buildCoverLetterPdfBytes(
  text: string,
): Uint8Array<ArrayBuffer> {
  const linesPerPage = 44;
  const wrapped = wrapCoverLetterLines(text);
  const pages: string[][] = [];
  for (let offset = 0; offset < wrapped.length; offset += linesPerPage) {
    pages.push(wrapped.slice(offset, offset + linesPerPage));
  }
  const pageObjectIds = pages.map((_, index) => 4 + index * 2);
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  pages.forEach((pageLines, index) => {
    const contentId = 5 + index * 2;
    const ops = [
      "BT",
      "/F1 11 Tf",
      "15.5 TL",
      "60 732 Td",
      ...pageLines.map((line, lineIndex) =>
        lineIndex === 0
          ? `(${escapePdfWinAnsi(line)}) Tj`
          : `T* (${escapePdfWinAnsi(line)}) Tj`,
      ),
      "ET",
    ].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const buffer = new ArrayBuffer(pdf.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < pdf.length; i += 1) {
    bytes[i] = pdf.charCodeAt(i);
  }
  return bytes;
}

export function coverLetterPdfFileName(
  details: ApplicationDetails,
  files: readonly ApplicationReviewAttachment[],
  letter: ApplicationReviewCard["letter"],
): string {
  const fields = new Set(letter?.fields ?? []);
  const attachedPdf = files.find(
    (file) => fields.has(file.field) && /\.pdf$/iu.test(file.fileName),
  );
  if (attachedPdf?.fileName.trim()) {
    return attachedPdf.fileName.trim().replace(/[/\\]/gu, "-");
  }
  const slug = (details.application.company || "application")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `${slug || "application"}-cover-letter.pdf`;
}
