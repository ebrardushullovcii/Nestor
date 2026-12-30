import type {
  GroupedProposalNote,
  ActiveProposalItem,
} from "./resume-review-proposals";
import { Button } from "@renderer/components/ui/button";
import { proposalFingerprint } from "./proposal-review-controls";

interface ResumeAssumptionsHeadingProps {
  totalAssumptions: number;
  keptCount: number;
  disabled: boolean;
  groupedSummaryProposals: GroupedProposalNote[];
  isKept: (groupKey: string, fingerprint: string) => boolean;
  comparedFields: Set<string>;
  jumpToProposal: (item: ActiveProposalItem, openEditor?: boolean) => void;
  setKept: (groupKey: string, fingerprint: string, value: boolean) => void;
  untrackedAddedSkills: string[];
}

export function ResumeAssumptionsHeading({
  totalAssumptions,
  keptCount,
  disabled,
  groupedSummaryProposals,
  isKept,
  comparedFields,
  jumpToProposal,
  setKept,
  untrackedAddedSkills,
}: ResumeAssumptionsHeadingProps) {
  return (
    <div className="grid gap-0.5 px-2.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-foreground">
          {totalAssumptions > keptCount ? (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              data-assumptions-unreviewed
            />
          ) : null}
          {totalAssumptions > 0
            ? keptCount > 0 && keptCount === totalAssumptions
              ? `All ${totalAssumptions.toLocaleString()} ${totalAssumptions === 1 ? "assumption" : "assumptions"} kept`
              : `Proposed assumptions (${totalAssumptions.toLocaleString()})${
                  keptCount > 0 ? ` · ${keptCount.toLocaleString()} kept` : ""
                }`
            : "No proposed assumptions left"}
        </span>
        {totalAssumptions > keptCount && !disabled ? (
          <div className="flex items-center gap-1.5">
            {groupedSummaryProposals.some(
              (group) =>
                !isKept(group.key, proposalFingerprint(group)) &&
                group.items.some((item) => comparedFields.has(item.fieldId)),
            ) ? (
              <Button
                onClick={() => {
                  const nextUnkept = groupedSummaryProposals.find(
                    (group) => !isKept(group.key, proposalFingerprint(group)),
                  );
                  const targetItem = nextUnkept?.items.find((item) =>
                    comparedFields.has(item.fieldId),
                  );
                  if (targetItem) jumpToProposal(targetItem, false);
                }}
                size="xs"
                title="Jump to the next unreviewed assumption in the diff below"
                type="button"
                variant="ghost"
              >
                Next unreviewed
              </Button>
            ) : null}
            {totalAssumptions >= 2 ? (
              <Button
                data-keep-all-assumptions
                onClick={() => {
                  for (const group of groupedSummaryProposals) {
                    setKept(group.key, proposalFingerprint(group), true);
                  }
                  for (const skill of untrackedAddedSkills) {
                    setKept(
                      `untracked-skill:${skill.trim().toLowerCase()}`,
                      skill.trim(),
                      true,
                    );
                  }
                }}
                size="xs"
                title="Mark all proposed assumptions as kept for this draft"
                type="button"
                variant="outline"
              >
                Keep all
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="leading-relaxed text-foreground-muted">
        {totalAssumptions > 0
          ? "These suggestions are never saved to your Profile. Check each place they appear."
          : "Every proposed assumption was removed or matches your base. Review the draft before approving."}
      </p>
    </div>
  );
}
