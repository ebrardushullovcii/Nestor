import type { ApplyResumeImportInput } from "./resume-import-apply-input";
import { resolveProofEntryProvenance } from "@nestor/contracts";
import { buildResolvedSelection } from "./resume-import-apply-selection";
import { mergeResolvedSelectionIntoWorkspace } from "./resume-import-apply-workspace";

export function applyResolvedResumeImportCandidatesToWorkspace(
  input: ApplyResumeImportInput,
) {
  const resolvedSelection = buildResolvedSelection(
    input.profile,
    input.searchPreferences,
    input.candidates,
    input.confirmedCandidateId ?? null,
  );

  // A role can be renamed while the independent proof reading is in flight.
  // Resolve an explicit attribution against the original saved roles first,
  // then carry that identity through the edit just like an already linked
  // proof. Never promote an inference or attach a deleted role to a namesake.
  if (input.proofSource) {
    for (const proof of resolvedSelection.proofBank) {
      if (proof.experienceId || !proof.employerName) continue;
      const source = resolveProofEntryProvenance(proof, input.proofSource);
      if (source.source !== "saved" || !source.experienceId) continue;
      const current = input.profile.experiences.find(
        (role) => !role.isDraft && role.id === source.experienceId,
      );
      if (!current) continue;
      proof.experienceId = current.id;
      proof.employerName = current.companyName;
      proof.roleTitle = current.title;
    }
  }

  return mergeResolvedSelectionIntoWorkspace(input, resolvedSelection);
}
