import type {
  ResumeDraftEntry,
  ResumeDraftSection,
  WorkHistoryReviewSuggestion,
} from "@nestor/contracts";
import type { createResumeDraftPatch } from "./resume-section-editor-helpers";

export interface ResumeEntryEditorCardProps {
  controlIdPrefix: string;
  disabled: boolean;
  entry: ResumeDraftEntry;
  entryIndex: number;
  focusTitle?: boolean;
  isSelected: boolean;
  section: ResumeDraftSection;
  showGeneratedMarkers: boolean;
  workHistoryReviewSuggestions: readonly WorkHistoryReviewSuggestion[];
  onChange: (nextSection: ResumeDraftSection) => void;
  onPatch: (
    patch: ReturnType<typeof createResumeDraftPatch>,
    revisionReason?: string | null,
  ) => void;
  onSelectEntry: (sectionId: string, entryId: string) => void;
  registerEntryRef: (entryId: string, node: HTMLElement | null) => void;
}
