const LEADING_BULLET_PATTERN = /^[\s●•▪◦‣\-–—*]+/u;
/**
 * Strips characters that XML 1.0 forbids (NUL and other C0 control codes,
 * DEL, U+FFFE/U+FFFF, and unpaired UTF-16 surrogates) so Word and Google Docs
 * always open the exported `.docx` without repair warnings.
 */
export function stripInvalidXmlChars(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < value.length) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          result += `${value[i] ?? ""}${value[i + 1] ?? ""}`;
          i += 1;
        }
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff && code !== 0x7f) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      result += value[i] ?? "";
    }
  }
  return result;
}

export function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function normalizeLineBreaks(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

export function stripLeadingBullet(value: string): string {
  return normalizeLineBreaks(value).replace(LEADING_BULLET_PATTERN, "").trim();
}

interface TextRunOptions {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  sizeHalfPoints?: number;
  characterStyle?: string;
}

function renderRunProperties(options?: TextRunOptions): string {
  if (!options) return "";
  const parts: string[] = [];
  if (options.characterStyle) {
    parts.push(`<w:rStyle w:val="${escapeXml(options.characterStyle)}"/>`);
  }
  if (options.bold) {
    parts.push("<w:b/><w:bCs/>");
  }
  if (options.italic) {
    parts.push("<w:i/><w:iCs/>");
  }
  if (options.color) {
    parts.push(`<w:color w:val="${escapeXml(options.color)}"/>`);
  }
  if (options.sizeHalfPoints !== undefined) {
    parts.push(
      `<w:sz w:val="${options.sizeHalfPoints}"/><w:szCs w:val="${options.sizeHalfPoints}"/>`,
    );
  }
  return parts.length > 0 ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
}

export function renderTextRun(text: string, options?: TextRunOptions): string {
  const lines = normalizeLineBreaks(text).split("\n");
  const content = lines
    .map(
      (line, index) =>
        `${index > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`,
    )
    .join("");
  return `<w:r>${renderRunProperties(options)}${content}</w:r>`;
}

interface ParagraphOptions {
  styleId: string;
  keepNext?: boolean;
  isBullet?: boolean;
}

export function renderParagraph(
  runsXml: string,
  options: ParagraphOptions,
): string {
  const pPrParts = [`<w:pStyle w:val="${escapeXml(options.styleId)}"/>`];
  if (options.keepNext) {
    pPrParts.push("<w:keepNext/>");
  }
  if (options.isBullet) {
    pPrParts.push('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  }
  return `<w:p><w:pPr>${pPrParts.join("")}</w:pPr>${runsXml}</w:p>`;
}

export function renderBodyParagraphs(
  text: string,
  styleId: string,
  keepLastWithNext = false,
): string[] {
  const blocks = normalizeLineBreaks(text)
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks.map((block, index) =>
    renderParagraph(renderTextRun(block), {
      styleId,
      keepNext: keepLastWithNext && index === blocks.length - 1,
    }),
  );
}

export function renderBulletParagraph(text: string): string {
  return renderParagraph(renderTextRun(text), {
    styleId: "ResumeBullet",
    isBullet: true,
  });
}
