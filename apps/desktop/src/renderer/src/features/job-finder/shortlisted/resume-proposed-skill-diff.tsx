import type { GroupedProposalNote } from "./resume-review-proposals";
import type { ResumeDraft } from "@nestor/contracts";
import type { RefObject } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ReviewSourceGroups } from "./resume-review-sources";
import { X } from "lucide-react";
import { cn } from "@renderer/lib/cn";

interface ResumeProposedSkillDiffProps {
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
}

export function ResumeProposedSkillDiff({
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
}: ResumeProposedSkillDiffProps) {
  return groupedTrackedSkillProposals.length > 0 ||
    untrackedAddedSkills.length > 0 ? (
    <div className="grid gap-1.5">
      <div className="grid gap-0.5">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
          Proposed skills (not in your Profile)
        </span>
        <p className="text-xs text-foreground-muted">
          Select a skill to remove it and review mentions in your resume.
        </p>
      </div>
      {groupedTrackedSkillProposals.map((group) => {
        const primaryItem = group.items[0]!;
        const groupJobRefs = [
          ...new Set(group.items.flatMap((item) => item.jobRefs)),
        ];
        const groupEvidenceRefs = [
          ...new Set(group.items.flatMap((item) => item.evidenceRefs)),
        ];
        return (
          <div
            key={group.key}
            className={cn(
              "grid gap-1.5 rounded-(--radius-field) border border-(--surface-panel-border) px-2 py-1.5 text-xs text-foreground-soft",
              group.items.some((item) => highlightedFieldId === item.fieldId) &&
                "ring-1 ring-ring",
            )}
            data-diff-field={primaryItem.fieldId}
            data-diff-fields={group.items.map((item) => item.fieldId).join(" ")}
            data-proposed-assumption={primaryItem.fieldId}
            data-proposed-skill-group
          >
            <div className="flex flex-wrap gap-1">
              {group.items.map((item) => (
                <button
                  aria-label={`Remove proposed skill ${item.text}`}
                  className="inline-flex items-center gap-1 rounded-full border border-(--warning-border) bg-background px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                  data-proposed-skill={item.fieldId}
                  {...removalProps(item.text)}
                  key={item.fieldId}
                  onClick={() => {
                    const sectionId = item.sectionId ?? fallbackSkillsSectionId;
                    if (sectionId) removeSkill(sectionId, item.text);
                  }}
                  type="button"
                >
                  <span>+ {item.text}</span>
                  <X className="size-2.5 text-foreground-muted" aria-hidden />
                </button>
              ))}
            </div>
            <p className="leading-relaxed">
              {group.assumption ?? "Proposed beyond your saved Profile facts."}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-foreground">
              {groupJobRefs.length > 0 || groupEvidenceRefs.length > 0 ? (
                <details className="w-full rounded-(--radius-field) bg-background/70 px-2 py-1">
                  <summary className="cursor-pointer font-medium text-foreground-soft">
                    Writer sources · Proposed skill
                    {group.items.length > 1 ? "s" : ""}
                  </summary>
                  <div className="mt-1.5 grid gap-1.5">
                    <ReviewSourceGroups
                      review={draft.writerReview}
                      evidenceRefs={groupEvidenceRefs}
                      jobRefs={groupJobRefs}
                    />
                  </div>
                </details>
              ) : null}
              <button
                type="button"
                disabled={disabled || regenerating}
                onClick={() => {
                  const names = group.items.map((item) => item.text).join(", ");
                  setNote(
                    (current) =>
                      `${current.trim() ? current.trim() + "\n" : ""}Revise skill proposal (${names}) — `,
                  );
                  noteInput.current?.focus();
                }}
                className="justify-self-start rounded py-0.5 font-medium text-foreground-soft underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
              >
                Request a revision
              </button>
            </div>
          </div>
        );
      })}
      {untrackedAddedSkills.length > 0 && fallbackSkillsSectionId ? (
        <div className="grid gap-1">
          {!hasTrackedReview ? (
            <p className="text-xs text-foreground-muted">
              Untracked additions (no saved writer note).
            </p>
          ) : null}
          <div className="flex flex-wrap gap-1">
            {untrackedAddedSkills.map((skill) => (
              <button
                aria-label={`Remove proposed skill ${skill}`}
                className="inline-flex items-center gap-1 rounded-full border border-(--warning-border) bg-background px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                {...removalProps(skill)}
                key={`added:${skill}`}
                onClick={() => removeSkill(fallbackSkillsSectionId, skill)}
                type="button"
              >
                <span>+ {skill}</span>
                <X className="size-2.5 text-foreground-muted" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  ) : null;
}
