import { formatProfileSetupReviewValue } from "../../profile/setup/profile-setup-screen-helpers";
import { type ResumeImportFieldCandidateSummary } from "@nestor/contracts";

import { formatStatusLabel } from "../../shared/job-finder-utils";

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
        <div className="text-(length:--text-body) leading-6 text-foreground-soft">
          {`Latest import kept ${candidates.length} reviewable suggestion${candidates.length === 1 ? "" : "s"} visible in setup.`}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div className="grid divide-y divide-(--surface-panel-border)">
          {candidates.slice(0, 4).map((candidate) => (
            <div className="py-3" key={candidate.id}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {candidate.label}
                </p>
                <span className="inline-flex items-center gap-1.5 text-xs text-foreground-soft">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-foreground-muted"
                  />
                  {formatStatusLabel(candidate.resolution)}
                </span>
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
