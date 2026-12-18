import type {
  ResumeRenderDocument,
  ResumeRenderSection,
  ResumeRenderSectionEntry,
} from "@nestor/contracts";

/**
 * Pure Office Open XML (`.docx`) part map for a rendered resume.
 * Kept free of ZIP/filesystem dependencies so `@nestor/job-finder` stays
 * runtime-agnostic and the desktop host packs it lazily with JSZip.
 */
export type ResumeDocxPartPath =
  | "[Content_Types].xml"
  | "_rels/.rels"
  | "word/_rels/document.xml.rels"
  | "word/styles.xml"
  | "word/numbering.xml"
  | "word/document.xml";

export type ResumeDocxParts = Record<ResumeDocxPartPath, string>;

const FONT_FAMILY = "Calibri";
const COLOR_INK = "111827";
const COLOR_BODY = "1F2937";
const COLOR_SUBTITLE = "374151";
const COLOR_MUTED = "4B5563";
const COLOR_SEPARATOR = "6B7280";
const COLOR_ACCENT = "1E3A5F";
const COLOR_RULE = "CBD5E1";

// US Letter (8.5" × 11") in twips with 0.625" margins -> 7.25" printable width.
const PAGE_WIDTH_TWIPS = 12240;
const PAGE_HEIGHT_TWIPS = 15840;
const PAGE_MARGIN_TWIPS = 900;
const CONTENT_WIDTH_TWIPS = PAGE_WIDTH_TWIPS - PAGE_MARGIN_TWIPS * 2;

const LEADING_BULLET_PATTERN = /^[\s●•▪◦‣\-–—*]+/u;
const LABELED_SKILL_LINE_PATTERN = /^([^:]{1,40}):\s+(.+)$/u;
const LABELED_PROJECT_TECH_STACK_PATTERN =
  /^(Skills used|Skills|Tech stack|Stack|Technologies|Tools|Technologien|Kenntnisse|Tecnolog[ií]as|Comp[eé]tences)\s*:\s*(.+)$/iu;
const PROJECT_PROSE_LIST_ITEM_PREFIX_PATTERN =
  /^(?:and|or|which|that|with|for|to|in|from|while|where|when)\s+/iu;
const PROJECT_STATUS_LINE_PATTERN =
  /^(?:(?:status|outcome)\s*:\s*)?(?:live(?:\s+on\s+(?:the\s+)?[\w\s./+-]+|\s+in\s+production)?|in\s+(?:active\s+)?(?:development|progress|production|beta|alpha)|active\s+development|under\s+development|work\s+in\s+progress|shipped(?:\s*[·•|-]\s*v?\d[\w.-]*)?|released(?:\s*[·•|-]?\s*v?\d[\w.-]*)?|launched|published|open[\s-]source|public\s+beta|private\s+beta|beta|alpha|prototype|archived|in\s+maintenance)$/iu;

function looksLikeProjectTechStackLine(
  line: string,
  allowUnlabeled: boolean,
): boolean {
  const cleaned = stripLeadingBullet(line);
  if (!cleaned) return false;
  if (LABELED_PROJECT_TECH_STACK_PATTERN.test(cleaned)) return true;
  if (!allowUnlabeled) return false;
  const withoutTrailingPeriod = cleaned.replace(/\.+$/u, "").trim();
  if (!withoutTrailingPeriod.includes(",")) return false;
  if (
    /[!?]/u.test(withoutTrailingPeriod) ||
    /\.\s+/u.test(withoutTrailingPeriod)
  ) {
    return false;
  }
  const items = withoutTrailingPeriod
    .split(/\s*,\s*/u)
    .map((item) => item.trim())
    .filter(Boolean);
  return (
    items.length >= 2 &&
    items.every(
      (item) =>
        item.length <= 45 &&
        item.split(/\s+/u).length <= 4 &&
        !PROJECT_PROSE_LIST_ITEM_PREFIX_PATTERN.test(item),
    )
  );
}

function extractProjectStatus(
  summary: string | null,
  hasBullets: boolean,
): { status: string | null; summary: string | null } {
  const rawSummary = summary?.trim() ?? "";
  if (!rawSummary) return { status: null, summary };
  const lines = normalizeLineBreaks(rawSummary)
    .split(/\s*\n\s*/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { status: null, summary };
  let techStackLine: string | null = null;
  if (
    lines.length >= 2 &&
    looksLikeProjectTechStackLine(lines[lines.length - 1]!, true)
  ) {
    techStackLine = lines.pop() ?? null;
  }
  if (lines.length === 0 || (lines.length === 1 && !hasBullets && !techStackLine)) {
    return { status: null, summary };
  }
  const candidate = stripLeadingBullet(lines[lines.length - 1]!)
    .replace(/\.+$/u, "")
    .trim();
  if (
    !candidate ||
    candidate.length > 48 ||
    /[!?]/u.test(candidate) ||
    /\.\s+/u.test(candidate) ||
    !PROJECT_STATUS_LINE_PATTERN.test(candidate)
  ) {
    return { status: null, summary };
  }
  const status = candidate.replace(/^(?:status|outcome)\s*:\s*/iu, "").trim();
  if (!status) return { status: null, summary };
  lines.pop();
  if (techStackLine) {
    lines.push(techStackLine);
  }
  return {
    status,
    summary: lines.length > 0 ? lines.join("\n") : null,
  };
}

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

function normalizeLineBreaks(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

function stripLeadingBullet(value: string): string {
  return normalizeLineBreaks(value).replace(LEADING_BULLET_PATTERN, "").trim();
}

function formatContactLabel(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/\/$/u, "");
}

function parseHttpUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function formatEntryDateRange(entry: ResumeRenderSectionEntry): string | null {
  const existing = entry.dateRange?.trim();
  if (existing) return existing;
  const start = entry.startDate?.trim() || null;
  const end = entry.isCurrent ? "Present" : entry.endDate?.trim() || null;
  if (start && end) {
    return start === end ? start : `${start} – ${end}`;
  }
  return start ?? end ?? null;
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

function renderTextRun(text: string, options?: TextRunOptions): string {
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

function renderParagraph(runsXml: string, options: ParagraphOptions): string {
  const pPrParts = [`<w:pStyle w:val="${escapeXml(options.styleId)}"/>`];
  if (options.keepNext) {
    pPrParts.push("<w:keepNext/>");
  }
  if (options.isBullet) {
    pPrParts.push('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  }
  return `<w:p><w:pPr>${pPrParts.join("")}</w:pPr>${runsXml}</w:p>`;
}

function renderBodyParagraphs(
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

function renderBulletParagraph(text: string): string {
  return renderParagraph(renderTextRun(text), {
    styleId: "ResumeBullet",
    isBullet: true,
  });
}

function renderHeaderParagraphs(
  document: ResumeRenderDocument,
  registerHyperlink: (url: string) => string,
): string[] {
  const paragraphs: string[] = [];
  const fullName = document.fullName.trim();
  const headline = document.headline?.trim() || null;
  const location = document.location?.trim() || null;

  const contactRuns: string[] = [];
  const appendContactSeparator = () => {
    if (contactRuns.length > 0) {
      contactRuns.push(
        renderTextRun("  ·  ", { color: COLOR_SEPARATOR, sizeHalfPoints: 19 }),
      );
    }
  };

  if (location) {
    contactRuns.push(
      renderTextRun(location, { color: COLOR_MUTED, sizeHalfPoints: 19 }),
    );
  }

  for (const item of document.contactItems) {
    const raw = item.text.trim();
    if (!raw) continue;
    appendContactSeparator();
    const isLinkField =
      item.field.endsWith("Url") || item.field === "additionalLinks";
    const href = isLinkField ? parseHttpUrl(raw) : null;
    if (href) {
      const rId = registerHyperlink(href);
      contactRuns.push(
        `<w:hyperlink r:id="${escapeXml(rId)}">${renderTextRun(
          formatContactLabel(raw),
          { characterStyle: "Hyperlink", sizeHalfPoints: 19 },
        )}</w:hyperlink>`,
      );
    } else {
      contactRuns.push(
        renderTextRun(isLinkField ? formatContactLabel(raw) : raw, {
          color: COLOR_MUTED,
          sizeHalfPoints: 19,
        }),
      );
    }
  }

  const hasContacts = contactRuns.length > 0;
  if (fullName) {
    paragraphs.push(
      renderParagraph(renderTextRun(fullName), {
        styleId: "ResumeName",
        keepNext: Boolean(headline || hasContacts),
      }),
    );
  }
  if (headline) {
    paragraphs.push(
      renderParagraph(renderTextRun(headline), {
        styleId: "ResumeHeadline",
        keepNext: hasContacts,
      }),
    );
  }
  if (hasContacts) {
    paragraphs.push(
      renderParagraph(contactRuns.join(""), { styleId: "ResumeContact" }),
    );
  }
  return paragraphs;
}

function sectionHasContent(section: ResumeRenderSection): boolean {
  if (section.text?.trim()) return true;
  if (section.bullets.some((bullet) => stripLeadingBullet(bullet.text))) {
    return true;
  }
  return section.entries.some(
    (entry) =>
      Boolean(entry.title?.trim()) ||
      Boolean(entry.subtitle?.trim()) ||
      Boolean(entry.heading?.trim()) ||
      Boolean(entry.summary?.trim()) ||
      entry.bullets.some((bullet) => stripLeadingBullet(bullet.text)),
  );
}

function renderSkillsSection(section: ResumeRenderSection): string[] {
  const paragraphs: string[] = [];
  if (section.text?.trim()) {
    paragraphs.push(...renderBodyParagraphs(section.text, "ResumeBody"));
  }
  for (const entry of section.entries) {
    const title = entry.title?.trim() || null;
    const itemParts = [
      entry.subtitle?.trim() || null,
      entry.summary?.trim() || null,
      ...entry.bullets.map((bullet) => stripLeadingBullet(bullet.text)),
    ].filter((part): part is string => Boolean(part));

    if (title) {
      const runs =
        itemParts.length > 0
          ? [
              renderTextRun(`${title}: `, { bold: true, color: COLOR_INK }),
              renderTextRun(itemParts.join(", ")),
            ]
          : [renderTextRun(title, { bold: true, color: COLOR_INK })];
      paragraphs.push(
        renderParagraph(runs.join(""), { styleId: "ResumeSkillLine" }),
      );
    } else if (itemParts.length > 0) {
      paragraphs.push(
        renderParagraph(renderTextRun(itemParts.join(", ")), {
          styleId: "ResumeSkillLine",
        }),
      );
    } else if (entry.heading?.trim()) {
      paragraphs.push(
        renderParagraph(renderTextRun(entry.heading.trim()), {
          styleId: "ResumeSkillLine",
        }),
      );
    }
  }

  const cleanedBullets = section.bullets
    .map((bullet) => stripLeadingBullet(bullet.text))
    .filter(Boolean);
  if (cleanedBullets.length > 0) {
    const labeledMatches = cleanedBullets.map((item) =>
      LABELED_SKILL_LINE_PATTERN.exec(item),
    );
    if (labeledMatches.every((match) => match !== null)) {
      for (const match of labeledMatches) {
        if (!match) continue;
        const label = match[1]?.trim() ?? "";
        const values = match[2]?.trim() ?? "";
        paragraphs.push(
          renderParagraph(
            `${renderTextRun(`${label}: `, { bold: true, color: COLOR_INK })}${renderTextRun(values)}`,
            { styleId: "ResumeSkillLine" },
          ),
        );
      }
    } else {
      paragraphs.push(
        renderParagraph(renderTextRun(cleanedBullets.join(", ")), {
          styleId: "ResumeBody",
        }),
      );
    }
  }

  return paragraphs;
}

function renderEntryParagraphs(
  entry: ResumeRenderSectionEntry,
  options?: { isProject?: boolean },
): string[] {
  const paragraphs: string[] = [];
  const title = entry.title?.trim() || null;
  const subtitle = entry.subtitle?.trim() || null;
  const location = entry.location?.trim() || null;
  const dateRange = formatEntryDateRange(entry);
  const bullets = entry.bullets
    .map((bullet) => stripLeadingBullet(bullet.text))
    .filter(Boolean);
  const extracted = options?.isProject
    ? extractProjectStatus(entry.summary ?? null, bullets.length > 0)
    : { status: null, summary: entry.summary ?? null };
  const summary = extracted.summary?.trim() || null;
  const projectStatus = extracted.status;

  const leftRuns: string[] = [];
  const singlePrimary = title ?? subtitle;
  if (title && subtitle) {
    leftRuns.push(renderTextRun(title, { bold: true, color: COLOR_INK }));
    leftRuns.push(renderTextRun(" — ", { color: COLOR_SEPARATOR }));
    leftRuns.push(
      renderTextRun(subtitle, { italic: true, color: COLOR_SUBTITLE }),
    );
  } else if (singlePrimary) {
    leftRuns.push(
      renderTextRun(singlePrimary, { bold: true, color: COLOR_INK }),
    );
  } else if (entry.heading?.trim()) {
    leftRuns.push(
      renderTextRun(entry.heading.trim(), { bold: true, color: COLOR_INK }),
    );
  }

  const metaText = [location, dateRange, projectStatus]
    .filter(Boolean)
    .join(" · ");
  const headerRuns = [...leftRuns];
  if (metaText) {
    headerRuns.push("<w:r><w:tab/></w:r>");
    headerRuns.push(
      renderTextRun(metaText, { color: COLOR_MUTED, sizeHalfPoints: 19 }),
    );
  }

  if (headerRuns.length > 0) {
    paragraphs.push(
      renderParagraph(headerRuns.join(""), {
        styleId: "ResumeEntryHeader",
        keepNext: Boolean(summary || bullets.length > 0),
      }),
    );
  }

  if (summary) {
    paragraphs.push(
      ...renderBodyParagraphs(
        summary,
        "ResumeEntrySummary",
        bullets.length > 0,
      ),
    );
  }

  for (const bullet of bullets) {
    paragraphs.push(renderBulletParagraph(bullet));
  }

  return paragraphs;
}

function renderSectionParagraphs(section: ResumeRenderSection): string[] {
  if (!sectionHasContent(section)) return [];
  const body =
    section.kind === "skills" || section.kind === "keywords"
      ? renderSkillsSection(section)
      : [
          ...(section.text?.trim()
            ? renderBodyParagraphs(section.text, "ResumeBody")
            : []),
          ...section.entries.flatMap((entry) =>
            renderEntryParagraphs(entry, {
              isProject: section.kind === "projects",
            }),
          ),
          ...section.bullets
            .map((bullet) => stripLeadingBullet(bullet.text))
            .filter(Boolean)
            .map(renderBulletParagraph),
        ];

  if (body.length === 0) return [];
  const heading = section.label.trim();
  return [
    ...(heading
      ? [
          renderParagraph(renderTextRun(heading), {
            styleId: "ResumeSectionHeading",
            keepNext: true,
          }),
        ]
      : []),
    ...body,
  ];
}

function buildContentTypesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`;
}

function buildRootRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
}

function buildDocumentRelsXml(
  hyperlinks: ReadonlyArray<{ id: string; target: string }>,
): string {
  const linkRows = hyperlinks
    .map(
      (link) =>
        `  <Relationship Id="${escapeXml(link.id)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${linkRows ? `\n${linkRows}` : ""}
</Relationships>`;
}

function buildNumberingXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="bullet"/>
      <w:lvlText w:val="•"/>
      <w:lvlJc w:val="left"/>
      <w:pPr>
        <w:ind w:left="360" w:hanging="180"/>
      </w:pPr>
      <w:rPr>
        <w:rFonts w:ascii="${FONT_FAMILY}" w:hAnsi="${FONT_FAMILY}" w:cs="${FONT_FAMILY}"/>
      </w:rPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1">
    <w:abstractNumId w:val="0"/>
  </w:num>
</w:numbering>`;
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${FONT_FAMILY}" w:hAnsi="${FONT_FAMILY}" w:eastAsia="${FONT_FAMILY}" w:cs="${FONT_FAMILY}"/>
        <w:color w:val="${COLOR_BODY}"/>
        <w:sz w:val="20"/>
        <w:szCs w:val="20"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:before="0" w:after="60" w:line="252" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeName">
    <w:name w:val="Resume Name"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="0" w:after="40" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr>
      <w:b/>
      <w:bCs/>
      <w:color w:val="${COLOR_INK}"/>
      <w:sz w:val="40"/>
      <w:szCs w:val="40"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeHeadline">
    <w:name w:val="Resume Headline"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr>
      <w:color w:val="${COLOR_SUBTITLE}"/>
      <w:sz w:val="22"/>
      <w:szCs w:val="22"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeContact">
    <w:name w:val="Resume Contact"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:spacing w:before="0" w:after="140" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr>
      <w:color w:val="${COLOR_MUTED}"/>
      <w:sz w:val="19"/>
      <w:szCs w:val="19"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeSectionHeading">
    <w:name w:val="Resume Section Heading"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:keepNext/>
      <w:pBdr>
        <w:bottom w:val="single" w:sz="6" w:space="3" w:color="${COLOR_RULE}"/>
      </w:pBdr>
      <w:spacing w:before="180" w:after="80" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr>
      <w:b/>
      <w:bCs/>
      <w:caps/>
      <w:color w:val="${COLOR_ACCENT}"/>
      <w:spacing w:val="12"/>
      <w:sz w:val="21"/>
      <w:szCs w:val="21"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeEntryHeader">
    <w:name w:val="Resume Entry Header"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:keepNext/>
      <w:tabs>
        <w:tab w:val="right" w:pos="${CONTENT_WIDTH_TWIPS}"/>
      </w:tabs>
      <w:spacing w:before="110" w:after="30" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr>
      <w:color w:val="${COLOR_INK}"/>
      <w:sz w:val="21"/>
      <w:szCs w:val="21"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeEntrySummary">
    <w:name w:val="Resume Entry Summary"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:widowControl/>
      <w:spacing w:before="0" w:after="50" w:line="252" w:lineRule="auto"/>
    </w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeBody">
    <w:name w:val="Resume Body"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:widowControl/>
      <w:spacing w:before="0" w:after="80" w:line="252" w:lineRule="auto"/>
    </w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeSkillLine">
    <w:name w:val="Resume Skill Line"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:widowControl/>
      <w:spacing w:before="0" w:after="45" w:line="252" w:lineRule="auto"/>
    </w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ResumeBullet">
    <w:name w:val="Resume Bullet"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:widowControl/>
      <w:numPr>
        <w:ilvl w:val="0"/>
        <w:numId w:val="1"/>
      </w:numPr>
      <w:spacing w:before="0" w:after="45" w:line="252" w:lineRule="auto"/>
      <w:ind w:left="360" w:hanging="180"/>
    </w:pPr>
  </w:style>
  <w:style w:type="character" w:styleId="Hyperlink">
    <w:name w:val="Hyperlink"/>
    <w:rPr>
      <w:color w:val="${COLOR_ACCENT}"/>
      <w:u w:val="single"/>
    </w:rPr>
  </w:style>
</w:styles>`;
}

/**
 * Converts a prepared `ResumeRenderDocument` into the complete set of
 * standards-compliant OOXML parts for a recruiter-ready `.docx` resume.
 */
export function buildResumeDocxParts(
  document: ResumeRenderDocument,
): ResumeDocxParts {
  const hyperlinks: Array<{ id: string; target: string }> = [];
  const registerHyperlink = (target: string): string => {
    const id = `rId${hyperlinks.length + 3}`;
    hyperlinks.push({ id, target });
    return id;
  };

  const paragraphs = [
    ...renderHeaderParagraphs(document, registerHyperlink),
    ...document.sections.flatMap(renderSectionParagraphs),
  ];

  const bodyContent = paragraphs.length > 0 ? paragraphs.join("") : "<w:p/>";
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>${bodyContent}<w:sectPr><w:pgSz w:w="${PAGE_WIDTH_TWIPS}" w:h="${PAGE_HEIGHT_TWIPS}"/><w:pgMar w:top="${PAGE_MARGIN_TWIPS}" w:right="${PAGE_MARGIN_TWIPS}" w:bottom="${PAGE_MARGIN_TWIPS}" w:left="${PAGE_MARGIN_TWIPS}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>`;

  return {
    "[Content_Types].xml": buildContentTypesXml(),
    "_rels/.rels": buildRootRelsXml(),
    "word/_rels/document.xml.rels": buildDocumentRelsXml(hyperlinks),
    "word/styles.xml": buildStylesXml(),
    "word/numbering.xml": buildNumberingXml(),
    "word/document.xml": documentXml,
  };
}
