import type {
  NeedsYouAnswerGroup,
  NeedsYouPageGroup,
  NeedsYouTriage,
} from "@nestor/contracts";
import type { WorkbenchItem } from "../answers/role-answers/employer-review-card";

export function triageSectionJumps({
  triage,
  recentGroups,
  recentWrites,
  recentPages,
  employerChoices,
  eligibilityChoices,
  writeItems,
}: {
  triage: NeedsYouTriage;
  recentGroups: NeedsYouAnswerGroup[];
  recentWrites: WorkbenchItem[];
  recentPages: NeedsYouPageGroup[];
  employerChoices: WorkbenchItem[];
  eligibilityChoices: WorkbenchItem[];
  writeItems: WorkbenchItem[];
}) {
  const empty =
    triage.answerOnce.length === 0 &&
    triage.onPage.length === 0 &&
    triage.writeUpload.length === 0;
  const recentEmpty =
    !recentGroups.length && !recentWrites.length && !recentPages.length;
  const sectionJumps = [
    recentGroups.length > 0
      ? { id: "answer-once", label: "Answer once", count: recentGroups.length }
      : null,
    employerChoices.length > 0
      ? {
          id: "employer-choice",
          label: "For one employer",
          count: employerChoices.length,
        }
      : null,
    eligibilityChoices.length > 0
      ? {
          id: "eligibility",
          label: "Eligibility",
          count: eligibilityChoices.length,
        }
      : null,
    recentPages.length > 0
      ? {
          id: "browser-steps",
          label: "Browser steps",
          count: recentPages.reduce((sum, g) => sum + g.items.length, 0),
        }
      : null,
    writeItems.length > 0
      ? {
          id: "write-upload",
          label: "Write or upload",
          count: writeItems.length,
        }
      : null,
  ].filter((entry): entry is { id: string; label: string; count: number } =>
    Boolean(entry),
  );
  const jumpToSection = (sectionId: string) => {
    const target = document.querySelector<HTMLElement>(
      `[data-needs-group="${CSS.escape(sectionId)}"]`,
    );
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return { empty, recentEmpty, sectionJumps, jumpToSection };
}
