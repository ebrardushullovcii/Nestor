import type {
  GroupedProposalNote,
  ActiveProposalItem,
} from "./resume-review-proposals";
import type { ResumeDraft, ResumeLevel } from "@nestor/contracts";
import { Check, Pencil } from "lucide-react";
import { type ReactNode } from "react";
import {
  ProposalCardActions,
  proposalFingerprint,
} from "./proposal-review-controls";
import { cn } from "@renderer/lib/cn";
import { type ResumeBaseProfile } from "../diff/resume-diff-types";

interface ResumeAssumptionListProps {
  groupedSummaryProposals: GroupedProposalNote[];
  isKept: (groupKey: string, fingerprint: string) => boolean;
  fallbackSkillsSectionId: string | null;
  comparedFields: Set<string>;
  editorKeyForProposal: (item: ActiveProposalItem) => string | null;
  jumpToProposal: (item: ActiveProposalItem, openEditor?: boolean) => void;
  disabled: boolean;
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
  setKept: (groupKey: string, fingerprint: string, value: boolean) => void;
  regenerating: boolean;
  removalProps: (skill: string) => { disabled: boolean; title: string };
  removeSkill: (sectionId: string, skill: string) => void;
}

export function ResumeAssumptionList({
  groupedSummaryProposals,
  isKept,
  fallbackSkillsSectionId,
  comparedFields,
  editorKeyForProposal,
  jumpToProposal,
  disabled,
  props,
  setKept,
  regenerating,
  removalProps,
  removeSkill,
}: ResumeAssumptionListProps) {
  return groupedSummaryProposals.length > 0 ? (
    <ul className="grid divide-y divide-(--surface-panel-border) border-t border-(--surface-panel-border)">
      {groupedSummaryProposals.map((group) => {
        const fingerprint = proposalFingerprint(group);
        const kept = isKept(group.key, fingerprint);
        const lone = group.items.length === 1 ? group.items[0] : null;
        const skillSectionId =
          lone?.kind === "skill"
            ? (lone.sectionId ?? fallbackSkillsSectionId)
            : null;
        return (
          <li
            key={group.key}
            className={cn(
              "relative grid gap-1.5 px-2.5 py-3",
              !kept &&
                "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-(--warning-text)/60",
            )}
            data-proposal-kept={kept ? "true" : undefined}
            data-shared-assumption-group={
              group.items.length > 1 ? "true" : undefined
            }
          >
            {group.assumption ? (
              <p
                className={cn(
                  "leading-relaxed",
                  kept ? "text-foreground-muted" : "text-foreground",
                )}
              >
                {group.assumption}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground-soft">
                {kept ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground-muted">
                    <Check aria-hidden className="size-3" />
                    Kept
                  </span>
                ) : null}
                {group.items.map((item, idx) => {
                  const hasDiffSection = comparedFields.has(item.fieldId);
                  const canInlineEdit =
                    hasDiffSection && editorKeyForProposal(item) !== null;
                  return (
                    <span
                      key={item.fieldId}
                      className="inline-flex max-w-full items-center gap-1"
                    >
                      {idx > 0 ? (
                        <span
                          aria-hidden
                          className="shrink-0 text-foreground-muted"
                        >
                          ·
                        </span>
                      ) : null}
                      {hasDiffSection ? (
                        <button
                          className="inline-flex min-h-6 min-w-0 items-center rounded px-1 py-0.5 text-left font-medium text-foreground-soft underline-offset-2 hover:bg-muted hover:text-foreground hover:underline"
                          data-jump-to-field={item.fieldId}
                          onClick={() => jumpToProposal(item, false)}
                          title="Jump to this item below"
                          type="button"
                        >
                          {item.label}
                        </button>
                      ) : (
                        <span className="min-w-0 font-medium">
                          {item.label}
                        </span>
                      )}
                      {canInlineEdit && !disabled ? (
                        <button
                          aria-label={`Edit ${item.label}`}
                          className="inline-flex min-h-6 shrink-0 items-center gap-0.5 whitespace-nowrap [overflow-wrap:normal] rounded px-1 py-0.5 text-xs text-foreground-muted hover:bg-muted hover:text-foreground"
                          data-edit-proposal={item.fieldId}
                          onClick={() => jumpToProposal(item, true)}
                          title="Jump to and edit this item"
                          type="button"
                        >
                          <Pencil className="size-2.5 shrink-0" aria-hidden />
                          Edit
                        </button>
                      ) : null}
                      {item.edited ? (
                        <span className="shrink-0 whitespace-nowrap font-normal text-foreground-muted">
                          (edited)
                        </span>
                      ) : null}
                    </span>
                  );
                })}
              </div>
              <ProposalCardActions
                disabled={disabled}
                kept={kept}
                labels={group.items.map((item) => item.label)}
                onRegenerateWithNote={props.onRegenerateWithNote}
                onToggleKept={() => setKept(group.key, fingerprint, !kept)}
                regenerating={regenerating}
                remove={
                  lone && skillSectionId
                    ? {
                        ...removalProps(lone.text),
                        onRemove: () => removeSkill(skillSectionId, lone.text),
                      }
                    : null
                }
              />
            </div>
          </li>
        );
      })}
    </ul>
  ) : null;
}
