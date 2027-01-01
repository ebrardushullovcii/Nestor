import type { ResumeDraft, ResumeLevel } from "@nestor/contracts";
import type { ResumeBaseProfile, ResumeBaseDiff } from "../diff/resume-diff-types";
import type { ActiveProposalItem } from "./resume-review-proposals";
import { groupProposalsByNote } from "./resume-review-proposals";
import { normalizeCompare } from "../diff/resume-diff-profile";
import {
  revisionLabel,
  resolveCurrentField,
  resolveRecordedBaseText,
  draftFieldId,
  isLanguageSkillsSection,
} from "./resume-review-fields";
import { useMemo } from "react";
import {
  proposalFingerprint,
  useKeptProposals,
} from "./proposal-review-controls";

export function useResumeProposals({
  draft,
  baseProfile,
  level,
  diff,
}: {
  draft: ResumeDraft;
  baseProfile: ResumeBaseProfile | null | undefined;
  level: ResumeLevel | null | undefined;
  diff: ResumeBaseDiff;
}) {
  const hasTrackedReview = Boolean(
    draft.writerReview && draft.writerReview.lines.length > 0,
  );
  const { trackedProseProposals, trackedSkillProposals, recordedSkillKeys } =
    useMemo(() => {
      const seen = new Set<string>();
      const prose: ActiveProposalItem[] = [];
      const skills: ActiveProposalItem[] = [];
      const recordedSkills = new Set<string>();
      for (const line of draft.writerReview?.lines ?? []) {
        const fieldId = draftFieldId(line.fieldId);
        if (seen.has(fieldId)) continue;
        seen.add(fieldId);
        const current = resolveCurrentField(draft, line.fieldId);
        if (!current.visible) continue;
        if (!line.inferred) {
          if (current.kind === "skill") {
            recordedSkills.add(current.text.trim().toLowerCase());
          }
          continue;
        }
        if (current.kind !== "skill") {
          const baseText = resolveRecordedBaseText(draft, baseProfile, current);
          if (
            baseText &&
            normalizeCompare(current.text) === normalizeCompare(baseText)
          ) {
            continue;
          }
        }
        const item: ActiveProposalItem = {
          fieldId,
          kind: current.kind,
          label:
            current.kind === "skill"
              ? `Skill · ${current.text}`
              : revisionLabel(draft, line.fieldId),
          assumption: line.assumption ?? null,
          text: current.text,
          edited: current.text !== line.writtenText,
          ...(current.sectionId ? { sectionId: current.sectionId } : {}),
          ...(current.entryId ? { entryId: current.entryId } : {}),
          ...(current.bulletId ? { bulletId: current.bulletId } : {}),
          evidenceRefs: line.evidenceRefs,
          jobRefs: line.jobRefs,
        };
        if (current.kind === "skill") {
          skills.push(item);
        } else {
          prose.push(item);
        }
      }
      return {
        trackedProseProposals: prose,
        trackedSkillProposals: skills,
        recordedSkillKeys: recordedSkills,
      };
    }, [draft, baseProfile]);
  const trackedSkillKeys = useMemo(
    () =>
      new Set(
        trackedSkillProposals.map((item) => item.text.trim().toLowerCase()),
      ),
    [trackedSkillProposals],
  );
  const untrackedAddedSkills = useMemo(() => {
    if (level !== "aggressive") return [];
    return (diff.skills?.addedSkills ?? []).filter((skill) => {
      const key = skill.trim().toLowerCase();
      return !trackedSkillKeys.has(key) && !recordedSkillKeys.has(key);
    });
  }, [diff.skills, level, recordedSkillKeys, trackedSkillKeys]);
  const nonProposedAddedSkills = useMemo(() => {
    if (level === "aggressive") return [];
    return (diff.skills?.addedSkills ?? []).filter(
      (skill) => !trackedSkillKeys.has(skill.trim().toLowerCase()),
    );
  }, [diff.skills, level, trackedSkillKeys]);
  const groupedSummaryProposals = useMemo(
    () =>
      groupProposalsByNote([
        ...trackedProseProposals,
        ...trackedSkillProposals,
      ]),
    [trackedProseProposals, trackedSkillProposals],
  );
  const groupedTrackedSkillProposals = useMemo(
    () => groupProposalsByNote(trackedSkillProposals),
    [trackedSkillProposals],
  );
  const totalAssumptions =
    groupedSummaryProposals.length + untrackedAddedSkills.length;
  const { isKept, setKept } = useKeptProposals(draft.id);
  const keptCount = groupedSummaryProposals.filter((group) =>
    isKept(group.key, proposalFingerprint(group)),
  ).length;
  const showAssumptionsSummary =
    level === "aggressive" ||
    trackedProseProposals.length > 0 ||
    trackedSkillProposals.length > 0;
  const fallbackSkillsSectionId = useMemo(
    () =>
      diff.skills?.sectionId ??
      draft.sections.find(
        (section) =>
          (section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section),
      )?.id ??
      null,
    [diff.skills, draft.sections],
  );
  const comparedFields = reviewedDiffFields(diff, trackedSkillProposals);
  return {
    hasTrackedReview,
    trackedSkillProposals,
    groupedSummaryProposals,
    groupedTrackedSkillProposals,
    totalAssumptions,
    isKept,
    setKept,
    keptCount,
    showAssumptionsSummary,
    fallbackSkillsSectionId,
    comparedFields,
    untrackedAddedSkills,
    nonProposedAddedSkills,
  };
}

function reviewedDiffFields(
  diff: ResumeBaseDiff,
  trackedSkillProposals: readonly ActiveProposalItem[],
) {
  // Titles, dates and other fields without a base comparison still have
  // citations. Show them with the revision, once per field.
  const comparedFields = new Set<string>();
  if (diff.headline) comparedFields.add("headline");
  if (diff.summary) comparedFields.add(`${diff.summary.sectionId}:text`);
  for (const group of diff.entries) {
    if (group.summaryChange) comparedFields.add(`${group.entryId}:summary`);
    for (const bullet of group.bulletChanges)
      if (bullet.kind !== "hidden") comparedFields.add(bullet.bulletId);
  }
  for (const item of trackedSkillProposals) {
    comparedFields.add(item.fieldId);
  }

  return comparedFields;
}
