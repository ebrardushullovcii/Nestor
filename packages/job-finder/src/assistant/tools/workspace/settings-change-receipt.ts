import type { AssistantPersonalState } from "../../session-state/store-reads";
import type { AssistantMessagePart } from "@nestor/contracts";
import { diffValues } from "../../../shared/change-diff";
import type { AssistantToolContext } from "../../turns/tool-kit";

export const SETTINGS_LABELS: Record<string, string> = {
  applicationAutomationMode: "Apply mode",
  salaryDisclosure: "Pay questions",
  convertSalaryCurrency: "Convert salary currency",
  resumeTemplateId: "Resume template",
  fontPreset: "Font",
  resumeApplicationMode: "Resume level",
  coverLetter: "Cover letters",
  aiBehavior: "AI behavior",
  collapseSideMenuWithAssistant:
    "Collapse the side menu while the assistant is open",
  writeResumesOnShortlist: "Write resumes when I shortlist",
  showInMenuBar: "Show Nestor in the menu bar",
  showInDock: "Show Nestor in the Dock",
  speedLevel: "Speed",
  speedLimits: "Custom speed limits",
  "speedLimits.searchPages": "Search pages at once",
  "speedLimits.applyAtOnce": "Applications at once",
  "speedLimits.waitingPages": "Waiting tabs kept open",
  tailoringMode: "Resume level",
  searchSelectivity: "Search selectivity",
};

/**
 * Settings writes go through the same narrow methods Settings uses, and the
 * before/after difference becomes the undo receipt.
 */
export async function recordSettingsChange(
  context: AssistantToolContext,
  before: AssistantPersonalState,
  after: AssistantPersonalState,
  summary: string,
): Promise<{ parts: AssistantMessagePart[]; receiptId: string | null }> {
  const labelFor = (path: readonly string[]) =>
    SETTINGS_LABELS[path.join(".")] ?? SETTINGS_LABELS[path[0] ?? ""] ?? null;
  const entries = [
    ...diffValues(before.settings, after.settings, { labelFor }).map(
      (entry) => ({
        ...entry,
        path: ["settings", ...entry.path],
      }),
    ),
    ...diffValues(
      {
        tailoringMode: before.searchPreferences.tailoringMode,
        searchSelectivity: before.searchPreferences.searchSelectivity,
      },
      {
        tailoringMode: after.searchPreferences.tailoringMode,
        searchSelectivity: after.searchPreferences.searchSelectivity,
      },
      { labelFor },
    )
      .filter((entry) =>
        ["tailoringMode", "searchSelectivity"].includes(entry.path[0] ?? ""),
      )
      .map((entry) => ({
        ...entry,
        path: ["search_preferences", ...entry.path],
      })),
  ];
  if (entries.length === 0) return { parts: [], receiptId: null };
  const recorded = await context.session.recordChange({
    target: "settings",
    targetId: null,
    summary,
    entries,
  });
  return { parts: [recorded.part], receiptId: recorded.receipt.id };
}
