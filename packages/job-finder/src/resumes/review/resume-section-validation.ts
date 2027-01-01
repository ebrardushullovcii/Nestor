import type {
  ResumeDraft,
  ResumeValidationIssue,
  ResumeDraftBullet,
} from "@nestor/contracts";
import { createResumeLineDuplicateIndex } from "../content/resume-line-duplicates";

function hasVisibleEntryContent(input: {
  title?: string | null;
  subtitle?: string | null;
  location?: string | null;
  dateRange?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  isCurrent?: boolean;
  summary?: string | null;
  bullets: readonly { included: boolean }[];
}): boolean {
  return (
    Boolean(input.title) ||
    Boolean(input.subtitle) ||
    Boolean(input.location) ||
    Boolean(input.dateRange) ||
    Boolean(input.startDate) ||
    Boolean(input.endDate) ||
    input.isCurrent === true ||
    Boolean(input.summary) ||
    input.bullets.some((bullet) => bullet.included)
  );
}

export function appendSectionIssues(
  includedSections: ResumeDraft["sections"],
  issues: ResumeValidationIssue[],
  isDuplicateBullet: ReturnType<typeof createResumeLineDuplicateIndex>,
) {
  function pushBulletIssues(args: {
    bullet: ResumeDraftBullet;
    sectionId: string;
    entryId?: string | null;
    isExperience: boolean;
  }) {
    if (isDuplicateBullet(args.bullet.text)) {
      issues.push({
        id: `issue_duplicate_${args.bullet.id}`,
        severity: "warning",
        category: "duplicate_bullet",
        sectionId: args.sectionId,
        entryId: args.entryId ?? null,
        bulletId: args.bullet.id,
        message: "This bullet duplicates another included bullet.",
      });
    }
  }

  for (const section of includedSections) {
    const includedBullets = section.bullets.filter((bullet) => bullet.included);
    const includedEntries = section.entries.filter((entry) => entry.included);
    const includedEntriesWithVisibleContent = includedEntries.filter((entry) =>
      hasVisibleEntryContent(entry),
    );

    if (
      !section.text &&
      includedBullets.length === 0 &&
      includedEntriesWithVisibleContent.length === 0
    ) {
      issues.push({
        id: `issue_empty_${section.id}`,
        severity: "warning",
        category: "empty_section",
        sectionId: section.id,
        entryId: null,
        bulletId: null,
        message: `${section.label} is included but has no content yet.`,
      });
    }

    for (const bullet of includedBullets) {
      pushBulletIssues({
        bullet,
        sectionId: section.id,
        isExperience: section.kind === "experience",
      });
    }

    const isDuplicateSummary = createResumeLineDuplicateIndex();
    for (const entry of includedEntries) {
      appendEntryIssues(entry, section, {
        issues,
        isDuplicateSummary,
        pushBulletIssues,
      });
    }
  }
}

function appendEntryIssues(
  entry: ResumeDraft["sections"][number]["entries"][number],
  section: ResumeDraft["sections"][number],
  {
    issues,
    isDuplicateSummary,
    pushBulletIssues,
  }: {
    issues: ResumeValidationIssue[];
    isDuplicateSummary: ReturnType<typeof createResumeLineDuplicateIndex>;
    pushBulletIssues: (args: {
      bullet: ResumeDraftBullet;
      sectionId: string;
      entryId?: string | null;
      isExperience: boolean;
    }) => void;
  },
) {
  if (!hasVisibleEntryContent(entry)) {
    issues.push({
      id: `issue_empty_entry_${entry.id}`,
      severity: "warning",
      category: "empty_section",
      sectionId: section.id,
      entryId: entry.id,
      bulletId: null,
      message: `${section.label} includes an empty entry that should be removed or filled in.`,
    });
  }

  if (entry.summary) {
    const repeatedSummary = isDuplicateSummary(entry.summary);
    if (repeatedSummary) {
      issues.push({
        id: `issue_duplicate_entry_${entry.id}`,
        severity: "warning",
        category: "duplicate_section_content",
        sectionId: section.id,
        entryId: entry.id,
        bulletId: null,
        message: `${section.label} repeats the same supporting content more than once.`,
      });
    }
  }

  for (const bullet of entry.bullets.filter((bullet) => bullet.included)) {
    pushBulletIssues({
      bullet,
      sectionId: section.id,
      entryId: entry.id,
      isExperience: entry.entryType === "experience",
    });
  }
}
