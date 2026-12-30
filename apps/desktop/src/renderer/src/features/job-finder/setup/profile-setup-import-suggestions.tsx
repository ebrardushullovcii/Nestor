import { formatProfileSetupReviewValue } from "../profile/profile-setup-screen-helpers";
import { type ResumeImportFieldCandidateSummary } from "@nestor/contracts";

import { Badge } from "@renderer/components/ui/badge";

import { formatStatusLabel } from "../shared/job-finder-utils";

function getImportConflictSummary(
  candidate: ResumeImportFieldCandidateSummary,
): string | null {
  if ((candidate.conflictChoices?.length ?? 0) < 2) {
    return null;
  }

  const sourceLabels = Array.from(
    new Set(
      (candidate.conflictChoices ?? []).map((choice) => choice.sourceLabel),
    ),
  );
  return sourceLabels.length > 0
    ? `Compare ${sourceLabels.join(" and ")} before confirming.`
    : "Compare imported alternatives before confirming.";
}

export function ImportSuggestions({
  candidates,
}: {
  candidates: readonly ResumeImportFieldCandidateSummary[];
}) {
  return (
    <>
      {/* Only the branch that carries a number says anything this card has
            not said: the other branch repeated the card description above it
            ("Import a resume first when you have one."). */}
      {candidates.length > 0 ? (
        <div className="rounded-(--radius-field) border border-dashed border-border/40 bg-background/50 p-4 text-(length:--text-body) leading-6 text-foreground">
          {`Latest import kept ${candidates.length} reviewable suggestion${candidates.length === 1 ? "" : "s"} visible in setup.`}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div className="grid gap-2">
          {candidates.slice(0, 4).map((candidate) => (
            <div
              className="rounded-(--radius-field) border border-border/25 bg-background/70 px-4 py-3"
              key={candidate.id}
            >
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {candidate.label}
                </p>
                <Badge variant="outline">
                  {formatStatusLabel(candidate.resolution)}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-foreground-soft">
                {formatProfileSetupReviewValue(
                  candidate.value ?? candidate.valuePreview,
                ) ??
                  candidate.evidenceText ??
                  "Review this imported suggestion."}
              </p>
              {(() => {
                const conflictSummary = getImportConflictSummary(candidate);
                return conflictSummary ? (
                  <p className="mt-1 text-(length:--text-body) leading-6 text-foreground-soft">
                    {conflictSummary}
                  </p>
                ) : null;
              })()}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
