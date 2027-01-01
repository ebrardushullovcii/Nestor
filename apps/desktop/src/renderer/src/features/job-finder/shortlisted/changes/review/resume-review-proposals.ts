import { normalizeCompare } from "../diff/resume-diff-profile";
import type { ResolvedField } from "./resume-review-fields";

export interface ActiveProposalItem {
  fieldId: string;
  kind: Exclude<ResolvedField["kind"], null>;
  label: string;
  assumption: string | null;
  text: string;
  edited: boolean;
  sectionId?: string;
  entryId?: string;
  bulletId?: string;
  evidenceRefs: string[];
  jobRefs: string[];
}

export interface GroupedProposalNote {
  key: string;
  assumption: string | null;
  items: ActiveProposalItem[];
}

export function groupProposalsByNote(
  items: readonly ActiveProposalItem[],
): GroupedProposalNote[] {
  const groups: GroupedProposalNote[] = [];
  const byNote = new Map<string, GroupedProposalNote>();
  for (const item of items) {
    const trimmed = item.assumption?.trim() || null;
    if (!trimmed) {
      groups.push({
        key: `single:${item.fieldId}`,
        assumption: null,
        items: [item],
      });
      continue;
    }
    const noteKey = normalizeCompare(trimmed);
    const existing = byNote.get(noteKey);
    if (existing) {
      existing.items.push(item);
    } else {
      const group: GroupedProposalNote = {
        key: `note:${noteKey}`,
        assumption: trimmed,
        items: [item],
      };
      byNote.set(noteKey, group);
      groups.push(group);
    }
  }
  return groups;
}
