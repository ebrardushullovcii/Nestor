import type { ResumeBaseDiff } from "./resume-diff-types";
import type {
  ActiveProposalItem,
  GroupedProposalNote,
} from "../review/resume-review-proposals";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { ResumeProposedSkillDiff } from "./resume-proposed-skill-diff";
import type { ResumeDraft } from "@nestor/contracts";
import { X } from "lucide-react";
import { restoreSkillInDraft } from "./resume-diff-edits";

interface ResumeSkillDiffProps {
  diff: ResumeBaseDiff;
  trackedSkillProposals: ActiveProposalItem[];
  groupedTrackedSkillProposals: GroupedProposalNote[];
  untrackedAddedSkills: string[];
  highlightedFieldId: string | null;
  removalProps: (skill: string) => { disabled: boolean; title: string };
  fallbackSkillsSectionId: string | null;
  removeSkill: (sectionId: string, skill: string) => void;
  draft: ResumeDraft;
  disabled: boolean;
  regenerating: boolean;
  setNote: Dispatch<SetStateAction<string>>;
  noteInput: RefObject<HTMLTextAreaElement | null>;
  hasTrackedReview: boolean;
  nonProposedAddedSkills: string[];
  onChange: (draft: ResumeDraft) => void;
}

export function ResumeSkillDiff({
  diff,
  trackedSkillProposals,
  groupedTrackedSkillProposals,
  untrackedAddedSkills,
  highlightedFieldId,
  removalProps,
  fallbackSkillsSectionId,
  removeSkill,
  draft,
  disabled,
  regenerating,
  setNote,
  noteInput,
  hasTrackedReview,
  nonProposedAddedSkills,
  onChange,
}: ResumeSkillDiffProps) {
  return diff.skills || trackedSkillProposals.length > 0 ? (
    <section
      className="grid gap-1.5 border-t border-(--surface-panel-border) pt-2.5 first:border-t-0 first:pt-0"
      data-diff-section="skills"
    >
      <span className="text-xs font-medium text-foreground-muted">Skills</span>
      {
        <ResumeProposedSkillDiff
          groupedTrackedSkillProposals={groupedTrackedSkillProposals}
          untrackedAddedSkills={untrackedAddedSkills}
          highlightedFieldId={highlightedFieldId}
          removalProps={removalProps}
          fallbackSkillsSectionId={fallbackSkillsSectionId}
          removeSkill={removeSkill}
          draft={draft}
          disabled={disabled}
          regenerating={regenerating}
          setNote={setNote}
          noteInput={noteInput}
          hasTrackedReview={hasTrackedReview}
        />
      }
      {nonProposedAddedSkills.length > 0 && diff.skills ? (
        <div className="grid gap-1">
          <span className="text-xs text-foreground-muted">
            Added to the skills list
          </span>
          <div className="flex flex-wrap gap-1">
            {nonProposedAddedSkills.map((skill) => (
              <button
                aria-label={`Remove skill ${skill}`}
                className="inline-flex items-center gap-1 rounded-full border border-(--control-border) bg-background px-2 py-0.5 text-xs text-foreground hover:border-(--control-border-hover) hover:bg-muted disabled:opacity-50"
                {...removalProps(skill)}
                key={`added:${skill}`}
                onClick={() => removeSkill(diff.skills!.sectionId, skill)}
                type="button"
              >
                <span>+ {skill}</span>
                <X className="size-2.5 text-foreground-muted" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {diff.skills && diff.skills.trimmedSkills.length > 0 ? (
        <div className="grid gap-1">
          <span className="text-xs text-foreground-muted">
            Trimmed from base
          </span>
          <div className="flex flex-wrap gap-1">
            {diff.skills.trimmedSkills.map((skill) => (
              <button
                aria-label={`Restore skill ${skill}`}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-(--control-border) px-2 py-0.5 text-xs text-foreground-muted hover:border-foreground-soft hover:text-foreground disabled:opacity-50"
                disabled={disabled}
                key={`trimmed:${skill}`}
                onClick={() =>
                  onChange(
                    restoreSkillInDraft(draft, diff.skills!.sectionId, skill),
                  )
                }
                title="Restore to this resume"
                type="button"
              >
                <span>{skill}</span>
                <span aria-hidden>+</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {diff.skills?.reordered ? (
        <p className="text-xs text-foreground-muted">
          Leading with: {diff.skills.visibleSkills.slice(0, 5).join(", ")}
        </p>
      ) : null}
    </section>
  ) : null;
}
