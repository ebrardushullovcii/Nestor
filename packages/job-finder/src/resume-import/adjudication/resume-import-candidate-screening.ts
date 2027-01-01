import type {
  ReconciliationWorkspace,
  ReconciliationOptions,
} from "./resume-import-reconciliation-input";
import type {
  ResumeImportFieldCandidate,
  ResumeDocumentBundle,
  CandidateExperience,
} from "@nestor/contracts";
import {
  foldLooseRecordFieldCandidates,
  FOLDED_INTO_RECORD_REASON,
} from "../field-evidence/resume-import-loose-record-fields";
import {
  normalizeContactLinkCandidate,
  isDuplicateLinkCandidate,
  DUPLICATE_LINK_REASON,
} from "../saved-profile/resume-import-duplicate-links";
import {
  cleanImportedValue,
  isClearlyResumeDateRange,
} from "../workflow/resume-import-common";
import { applyCandidateResolution } from "./resume-import-candidate-resolution";
import {
  normalizeCertificationNamesFromSiblings,
  isRedundantUnstructuredRecordCandidate,
  isSchoolOnlyEducationCandidate,
} from "../saved-profile/resume-import-record-siblings";
import { normalizeRecordCandidateForReconciliation } from "../saved-profile/resume-import-record-normalization";
import {
  hasMeaningfulRecordValue,
  isEmptyCandidateValue,
  EMPTY_VALUE_REASON,
} from "./resume-import-candidate-targets";
import {
  recordCandidateMatchesWorkspace,
  candidateMatchesWorkspace,
} from "../saved-profile/resume-import-saved-collection-matching";
import { validateResumeImportSourceCandidate } from "../field-evidence/resume-import-source-validation";
import type { findResumeImportIdentityConflicts } from "../resume-identity";
import { candidateSharesMaterialTextVisionConflict } from "./resume-import-source-conflicts";

export function normalizeImportCandidates(
  context: ReconciliationWorkspace,
  candidates: readonly ResumeImportFieldCandidate[],
  resolved: ResumeImportFieldCandidate[],
  {
    bundle,
    options,
  }: {
    bundle: ResumeDocumentBundle | undefined;
    options: ReconciliationOptions;
  },
) {
  const { profile, searchPreferences } = context;
  const { candidates: foldedCandidates, foldedAway } =
    foldLooseRecordFieldCandidates(
      candidates.map((candidate) =>
        normalizeContactLinkCandidate({
          ...candidate,
          value: cleanImportedValue(
            candidate.value,
          ) as ResumeImportFieldCandidate["value"],
        }),
      ),
    );
  for (const candidate of foldedAway) {
    resolved.push(
      applyCandidateResolution(
        { profile, searchPreferences },
        candidate,
        "rejected",
        { reason: FOLDED_INTO_RECORD_REASON },
      ),
    );
  }
  const normalizedCandidates: ResumeImportFieldCandidate[] = [];
  const recordCandidates = normalizeCertificationNamesFromSiblings(
    foldedCandidates.map((candidate) =>
      normalizeRecordCandidateForReconciliation(
        candidate,
        bundle,
        options.readByModel === true,
      ),
    ),
  );
  for (const normalized of recordCandidates) {
    if (!hasMeaningfulRecordValue(normalized)) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          normalized,
          "rejected",
          { reason: "empty_record_candidate" },
        ),
      );
      continue;
    }
    if (isRedundantUnstructuredRecordCandidate(normalized, recordCandidates)) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          normalized,
          "rejected",
        ),
      );
      continue;
    }
    if (
      isSchoolOnlyEducationCandidate(normalized) &&
      recordCandidateMatchesWorkspace(profile, normalized)
    ) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          normalized,
          "rejected",
        ),
      );
      continue;
    }
    const checked = options.readByModel
      ? { candidate: normalized, reject: false, review: false }
      : validateResumeImportSourceCandidate(
          normalized,
          bundle,
          recordCandidates,
        );
    if (checked.reject || checked.review) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          checked.candidate,
          checked.reject ? "rejected" : "needs_review",
          {
            reason: checked.reject
              ? "invalid_source_structure"
              : "import_shape_requires_review",
          },
        ),
      );
    } else normalizedCandidates.push(checked.candidate);
  }
  return normalizedCandidates;
}

export function filterCandidatesForGrouping(
  context: ReconciliationWorkspace,
  normalizedCandidates: ResumeImportFieldCandidate[],
  resolved: ResumeImportFieldCandidate[],
  {
    identityConflicts,
    effectiveExperiences,
    options,
  }: {
    identityConflicts: ReturnType<typeof findResumeImportIdentityConflicts>;
    effectiveExperiences: readonly CandidateExperience[];
    options: ReconciliationOptions;
  },
) {
  const { profile, searchPreferences } = context;
  const candidatesForGrouping: ResumeImportFieldCandidate[] = [];

  for (const candidate of normalizedCandidates) {
    if (isEmptyCandidateValue(candidate.value)) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
          { reason: EMPTY_VALUE_REASON },
        ),
      );
      continue;
    }

    if (!hasMeaningfulRecordValue(candidate)) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
          { reason: "empty_record_candidate" },
        ),
      );
      continue;
    }

    if (
      !options.readByModel &&
      (candidate.target.key === "phone" ||
        candidate.target.key === "backupPhone") &&
      isClearlyResumeDateRange(candidate.value)
    ) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
          { reason: "invalid_phone_candidate" },
        ),
      );
      continue;
    }

    if (isDuplicateLinkCandidate(profile, candidate, normalizedCandidates)) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
          { reason: DUPLICATE_LINK_REASON },
        ),
      );
      continue;
    }

    if (
      candidateMatchesWorkspace(
        profile,
        searchPreferences,
        candidate,
        effectiveExperiences,
      )
    ) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
          { experiences: effectiveExperiences },
        ),
      );
      continue;
    }

    const identityConflict = identityConflicts.get(candidate.id);
    if (
      identityConflict &&
      !candidateSharesMaterialTextVisionConflict(
        candidate,
        normalizedCandidates,
      )
    ) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "needs_review",
          { reason: `identity_mismatch_requires_review: ${identityConflict}` },
        ),
      );
      continue;
    }

    if (
      isRedundantUnstructuredRecordCandidate(candidate, normalizedCandidates)
    ) {
      resolved.push(
        applyCandidateResolution(
          { profile, searchPreferences },
          candidate,
          "rejected",
        ),
      );
      continue;
    }

    candidatesForGrouping.push(candidate);
  }
  return candidatesForGrouping;
}
