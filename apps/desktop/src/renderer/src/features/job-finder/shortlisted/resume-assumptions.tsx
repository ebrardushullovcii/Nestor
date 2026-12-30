import type {
  GroupedProposalNote,
  ActiveProposalItem,
} from "./resume-review-proposals";
import { ResumeAssumptionsHeading } from "./resume-assumptions-heading";
import { ResumeAssumptionList } from "./resume-assumption-list";
import type { ResumeDraft, ResumeLevel } from "@nestor/contracts";
import { type ReactNode } from "react";
import { type ResumeBaseProfile } from "./resume-diff-types";

interface ResumeAssumptionsProps {
  showAssumptionsSummary: boolean;
  hasTrackedReview: boolean;
  level: "original" | "light" | "tailored" | "aggressive" | null | undefined;
  totalAssumptions: number;
  keptCount: number;
  disabled: boolean;
  groupedSummaryProposals: GroupedProposalNote[];
  isKept: (groupKey: string, fingerprint: string) => boolean;
  comparedFields: Set<string>;
  jumpToProposal: (item: ActiveProposalItem, openEditor?: boolean) => void;
  setKept: (groupKey: string, fingerprint: string, value: boolean) => void;
  untrackedAddedSkills: string[];
  fallbackSkillsSectionId: string | null;
  editorKeyForProposal: (item: ActiveProposalItem) => string | null;
  props: {
    draft: ResumeDraft;
    expanded?: boolean;
    onExpandChange?: (open: boolean) => void;
    reviewActions?: ReactNode;
    level?: ResumeLevel | null;
    baseProfile?: ResumeBaseProfile | null;
    disabled: boolean;
    regenerating: boolean;
    onChange: (draft: ResumeDraft) => void;
    onRegenerateWithNote: (
      note: string,
    ) => Promise<boolean | void> | boolean | void;
    className?: string;
  };
  regenerating: boolean;
  removalProps: (skill: string) => { disabled: boolean; title: string };
  removeSkill: (sectionId: string, skill: string) => void;
}

export function ResumeAssumptions({
  showAssumptionsSummary,
  hasTrackedReview,
  level,
  totalAssumptions,
  keptCount,
  disabled,
  groupedSummaryProposals,
  isKept,
  comparedFields,
  jumpToProposal,
  setKept,
  untrackedAddedSkills,
  fallbackSkillsSectionId,
  editorKeyForProposal,
  props,
  regenerating,
  removalProps,
  removeSkill,
}: ResumeAssumptionsProps) {
  return showAssumptionsSummary ? (
    <section
      className="grid rounded-(--radius-field) border border-(--surface-panel-border) text-foreground-soft"
      data-aggressive-assumptions-summary
    >
      {!hasTrackedReview && level === "aggressive" ? (
        <div className="grid gap-0.5 px-2.5 py-2">
          <span className="flex items-center gap-1.5 font-semibold text-foreground">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
            />
            Aggressive draft — proposal notes unavailable
          </span>
          <p className="leading-relaxed">
            This older draft has no saved per-claim proposal notes. Compare it
            with your Profile before approving, or rewrite it to see what the
            writer inferred.
          </p>
        </div>
      ) : (
        <ResumeAssumptionsHeading
          totalAssumptions={totalAssumptions}
          keptCount={keptCount}
          disabled={disabled}
          groupedSummaryProposals={groupedSummaryProposals}
          isKept={isKept}
          comparedFields={comparedFields}
          jumpToProposal={jumpToProposal}
          setKept={setKept}
          untrackedAddedSkills={untrackedAddedSkills}
        />
      )}
      {
        <ResumeAssumptionList
          groupedSummaryProposals={groupedSummaryProposals}
          isKept={isKept}
          fallbackSkillsSectionId={fallbackSkillsSectionId}
          comparedFields={comparedFields}
          editorKeyForProposal={editorKeyForProposal}
          jumpToProposal={jumpToProposal}
          disabled={disabled}
          props={props}
          setKept={setKept}
          regenerating={regenerating}
          removalProps={removalProps}
          removeSkill={removeSkill}
        />
      }
      {untrackedAddedSkills.length > 0 ? (
        <div className="grid gap-0.5 border-t border-(--surface-panel-border) px-2.5 py-2">
          <span className="font-medium text-foreground">
            Skills not in your Profile ({untrackedAddedSkills.length}):{" "}
            {untrackedAddedSkills.join(", ")}
          </span>
          <p className="text-foreground-muted">
            Manage these skills and review matching text in Skills below.
          </p>
        </div>
      ) : null}
    </section>
  ) : null;
}
