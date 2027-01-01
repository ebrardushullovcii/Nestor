import type {
  ResumeRenderSection,
  ResumeRenderSectionEntry,
} from "@nestor/contracts";
import {
  COLOR_INK,
  COLOR_SUBTITLE,
  COLOR_MUTED,
  COLOR_SEPARATOR,
} from "./resume-docx-theme";
import {
  renderTextRun,
  renderParagraph,
  renderBodyParagraphs,
  renderBulletParagraph,
  stripLeadingBullet,
  normalizeLineBreaks,
} from "./resume-docx-paragraphs";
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
  if (
    lines.length === 0 ||
    (lines.length === 1 && !hasBullets && !techStackLine)
  ) {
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
  renderSkillEntries(section.entries, paragraphs);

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

  const leftRuns = renderEntryPrimaryRuns(entry, title, subtitle);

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

export function renderSectionParagraphs(
  section: ResumeRenderSection,
): string[] {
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

function renderSkillEntries(
  entries: ResumeRenderSection["entries"],
  paragraphs: string[],
) {
  for (const entry of entries) {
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
}

function renderEntryPrimaryRuns(
  entry: ResumeRenderSectionEntry,
  title: string | null,
  subtitle: string | null,
): string[] {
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

  return leftRuns;
}
