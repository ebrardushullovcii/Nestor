import {
  ResumeTemplateIdSchema,
  type ResumeRenderDocument,
  type ResumeTemplateId,
} from "@nestor/contracts";

type TemplatePrintLayout = {
  marginInches: { vertical: number; horizontal: number };
  bodyLineHeightRem: number;
  firstSectionGapRem: number;
  sectionGapRem: number;
  header: { fixedPadding: string; nameSizeRem: number; contacts: string };
  skills: { flow: "inline" | "matrix"; fixedPadding: string };
  education: { position: "opening" | "supporting"; fixedPadding: string };
  extraBlock?: string;
};

// Letter print styles in job-finder-resume-renderer.ts. Use the renderer's
// units for fixed geometry and let the writer budget text wrapping separately.
const printLayouts = {
  classic_ats: {
    marginInches: { vertical: 0.52, horizontal: 0.62 },
    bodyLineHeightRem: 1.225,
    firstSectionGapRem: 0.68,
    sectionGapRem: 0.62,
    header: {
      fixedPadding: "0.54rem + two 1px rules",
      nameSizeRem: 1.82,
      contacts: "one wrapping row",
    },
    skills: { flow: "inline", fixedPadding: "none" },
    education: { position: "supporting", fixedPadding: "0.12in above section" },
  },
  modern_split: {
    marginInches: { vertical: 0.54, horizontal: 0.64 },
    bodyLineHeightRem: 1.225,
    firstSectionGapRem: 0.64,
    sectionGapRem: 0.58,
    header: {
      fixedPadding: "0.58rem + 0.06in top rule + 1px bottom rule",
      nameSizeRem: 1.92,
      contacts: "one wrapping row",
    },
    skills: { flow: "matrix", fixedPadding: "0.24in + two 1px rules" },
    education: { position: "supporting", fixedPadding: "0.12in above section" },
  },
  compact_exec: {
    marginInches: { vertical: 0.44, horizontal: 0.54 },
    bodyLineHeightRem: 1.092,
    firstSectionGapRem: 0.58,
    sectionGapRem: 0.5,
    header: {
      fixedPadding: "0.54rem + 2px top rule + 1px bottom rule",
      nameSizeRem: 1.54,
      contacts: "one wrapping row",
    },
    skills: {
      flow: "inline",
      fixedPadding: "0.08rem and a 1px bottom rule on the skills paragraph",
    },
    education: { position: "supporting", fixedPadding: "0.08in above section" },
  },
  technical_matrix: {
    marginInches: { vertical: 0.48, horizontal: 0.58 },
    bodyLineHeightRem: 1.204,
    firstSectionGapRem: 0.62,
    sectionGapRem: 0.54,
    header: {
      fixedPadding: "0.34rem + 0.06in + 2px bottom rule",
      nameSizeRem: 1.62,
      contacts: "one row per contact",
    },
    skills: {
      flow: "matrix",
      fixedPadding:
        "0.24in + two 1px rules; each group adds 0.12rem and a 1px rule",
    },
    education: { position: "supporting", fixedPadding: "0.12in above section" },
  },
  project_showcase: {
    marginInches: { vertical: 0.56, horizontal: 0.66 },
    bodyLineHeightRem: 1.225,
    firstSectionGapRem: 0.68,
    sectionGapRem: 0.64,
    header: {
      fixedPadding: "0.38rem + 1px bottom rule",
      nameSizeRem: 1.96,
      contacts: "one wrapping row",
    },
    skills: { flow: "matrix", fixedPadding: "0.24in + two 1px rules" },
    education: { position: "supporting", fixedPadding: "0.12in above section" },
    extraBlock:
      "Projects lead and add 0.32in padding plus two rules when shown.",
  },
  credentials_focus: {
    marginInches: { vertical: 0.52, horizontal: 0.64 },
    bodyLineHeightRem: 1.225,
    firstSectionGapRem: 0.64,
    sectionGapRem: 0.58,
    header: {
      fixedPadding: "0.34in + 3px top rule + 1px bottom rule",
      nameSizeRem: 1.8,
      contacts: "one wrapping row",
    },
    skills: {
      flow: "inline",
      fixedPadding: "0.08rem and a 1px bottom rule on the skills paragraph",
    },
    education: {
      position: "opening",
      fixedPadding: "0.26in + two rules; each entry adds 0.12in and a 1px rule",
    },
  },
  timeline_longform: {
    marginInches: { vertical: 0.4, horizontal: 0.52 },
    bodyLineHeightRem: 1,
    firstSectionGapRem: 0.48,
    sectionGapRem: 0.42,
    header: {
      fixedPadding: "0.28rem + 3px bottom rule",
      nameSizeRem: 1.48,
      contacts: "one wrapping row above the name",
    },
    skills: { flow: "inline", fixedPadding: "none" },
    education: { position: "supporting", fixedPadding: "0.08in above section" },
    extraBlock:
      "Career Snapshot adds a section heading, up to three rows, 0.2in padding, and two rules.",
  },
  career_pivot: {
    marginInches: { vertical: 0.52, horizontal: 0.64 },
    bodyLineHeightRem: 1.225,
    firstSectionGapRem: 0.64,
    sectionGapRem: 0.58,
    header: {
      fixedPadding: "0.30in + 0.055in top rule + 1px bottom rule",
      nameSizeRem: 1.78,
      contacts: "one wrapping row",
    },
    skills: { flow: "matrix", fixedPadding: "0.24in + two 1px rules" },
    education: { position: "supporting", fixedPadding: "0.12in above section" },
    extraBlock:
      "Projects precede Experience and add 0.32in padding plus two rules when shown.",
  },
} satisfies Record<ResumeTemplateId, TemplatePrintLayout>;

const letterPaperInches = { height: 11, width: 8.5 };

function sourceLines(text: string | null) {
  return text ? text.split("\n").length : 0;
}

function countRetainedSource(source: ResumeRenderDocument) {
  const skills = source.sections.filter(
    ({ id }) => id === "section_skills" || id === "section_additional_skills",
  );
  return {
    nameLines: 1,
    headlineLines: sourceLines(source.headline),
    contactItems: source.contactItems.length + Number(Boolean(source.location)),
    skillGroups: skills.length,
    skillItems: skills.reduce(
      (count, { bullets }) => count + bullets.length,
      0,
    ),
    sections: source.sections
      .filter((section) => !skills.includes(section))
      .map((section) => ({
        section: section.label,
        sectionHeadingLines: 1,
        entryHeadingLines: section.entries.filter((entry) => entry.heading)
          .length,
        proseLines: section.entries.reduce(
          (count, entry) => count + sourceLines(entry.summary),
          sourceLines(section.text),
        ),
        bulletLines: section.entries.reduce(
          (count, entry) => count + entry.bullets.length,
          section.bullets.length,
        ),
      })),
  };
}

function estimateFixedChromeLines(
  layout: TemplatePrintLayout,
  retained: ReturnType<typeof countRetainedSource>,
): number {
  const headerLines =
    4.5 +
    (layout.header.contacts === "one row per contact"
      ? Math.max(0, retained.contactItems - 1) * 0.65
      : 0);
  const totalSections =
    retained.sections.length + (retained.skillGroups > 0 ? 1 : 0);
  const sectionChrome = totalSections * 2;
  const entryHeadings = retained.sections.reduce(
    (sum, section) => sum + section.entryHeadingLines,
    0,
  );
  const entryChrome = entryHeadings * 1.5;
  const matrixPadding = layout.skills.flow === "matrix" ? 1.5 : 0;
  const extraBlockChrome = layout.extraBlock ? 1.5 : 0;
  const pageBreakReserve = 4;
  return Math.ceil(
    headerLines +
      sectionChrome +
      entryChrome +
      matrixPadding +
      extraBlockChrome +
      pageBreakReserve,
  );
}

export function buildResumeTemplateLayoutFacts(
  templateId: string,
  source: ResumeRenderDocument | undefined,
) {
  const parsed = ResumeTemplateIdSchema.safeParse(templateId);
  if (!parsed.success) return undefined;
  const layout = printLayouts[parsed.data];
  const { vertical, horizontal } = layout.marginInches;
  const longform = parsed.data === "timeline_longform";
  const printableWidth = Number(
    (letterPaperInches.width - 2 * horizontal).toFixed(2),
  );
  const printableHeight = Number(
    (letterPaperInches.height - 2 * vertical).toFixed(2),
  );
  // Calibrated to IBM Plex Sans / Space Grotesk at the template's body scale
  // inside the bullet text column (printable width minus bullet gutter).
  const bodyFontScale = layout.bodyLineHeightRem / 1.225;
  const approximateCharsPerBodyLine = Math.round(
    (printableWidth * 96 - 20) / (7.35 * bodyFontScale),
  );
  const approximateWordsPerBodyLine = Math.max(
    10,
    Math.round(approximateCharsPerBodyLine / 6.4),
  );
  const retainedSourceLines = source ? countRetainedSource(source) : undefined;
  return {
    templateId: parsed.data,
    paperInches: letterPaperInches,
    printableInches: {
      height: printableHeight,
      width: printableWidth,
    },
    approximateCharsPerBodyLine,
    approximateWordsPerBodyLine,
    ...(retainedSourceLines
      ? {
          estimatedFixedChromeLines: estimateFixedChromeLines(
            layout,
            retainedSourceLines,
          ),
        }
      : {}),
    ...layout,
    header: {
      ...layout.header,
      nameLineHeightMultiplier: 1.04,
      headlineLineHeightRem: longform
        ? 1.118
        : parsed.data === "compact_exec"
          ? 1.17
          : 1.222,
    },
    entryHeadingLineHeightRem: longform ? 1.0416 : 1.1648,
    defaultGapBeforeEntryRem: 0.24,
    defaultGapAfterEntryHeadingRem: longform ? 0.11 : 0.18,
    bulletGapRem: 0.12,
    keepTogether: [
      "Header on page 1, including name, headline, and contacts.",
      "A section heading stays with the start of its next block. An entry heading stays with its lead summary and first bullet when present. Charge their combined height at a page break.",
      "Each individual bullet, entry summary, and skills matrix group stays whole. Roles and projects can break between bullets.",
    ],
    ...(retainedSourceLines ? { retainedSourceLines } : {}),
  };
}
