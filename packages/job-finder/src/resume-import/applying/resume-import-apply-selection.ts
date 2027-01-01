import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  isRecordTarget,
  isListTarget,
  shouldPreferCandidateOverExistingValue,
  candidateScore,
} from "../resume-import-reconciliation";
import { selectRecord } from "./resume-import-apply-record-selection";
import { selectList } from "./resume-import-apply-list-selection";
import {
  selectIdentity,
  selectAddress,
  selectContact,
  selectApplicationIdentityAndNarrative,
} from "./resume-import-apply-identity-selection";
import { selectCompensation } from "./resume-import-apply-compensation";
import { selectEligibility } from "./resume-import-apply-eligibility";

export function buildResolvedSelection(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
  confirmedCandidateId: string | null = null,
): ResolvedResumeImportSelection {
  const autoApplied = candidates.filter(
    (candidate) => candidate.resolution === "auto_applied",
  );
  const selection: ResolvedResumeImportSelection = {
    scalarFields: {},
    experiences: [],
    education: [],
    certifications: [],
    links: [],
    projects: [],
    spokenLanguages: [],
    proofBank: [],
  };

  const scalarCandidates = new Map<string, ResumeImportFieldCandidate>();

  for (const candidate of autoApplied) {
    const key = `${candidate.target.section}.${candidate.target.key}`;

    if (isRecordTarget(candidate)) {
      selectRecord(profile, selection, candidate, confirmedCandidateId);
      continue;
    }
    if (isListTarget(candidate)) {
      selectList(selection, candidate, confirmedCandidateId);
      continue;
    }
    rankScalarCandidate(key, candidate, scalarCandidates, {
      profile,
      searchPreferences,
      confirmedCandidateId,
    });
  }

  for (const [key, candidate] of scalarCandidates) {
    const value = candidate.value;
    selectIdentity(key, value, selection);
    selectAddress(key, value, selection, candidate.target.key);
    selectContact(key, value, selection);
    selectCompensation(key, value, selection, {
      scalarCandidates,
      candidate,
      confirmedCandidateId,
    });
    selectApplicationIdentityAndNarrative(key, value, selection);
    selectEligibility(key, value, selection, {
      candidate,
      confirmedCandidateId,
    });
  }

  return selection;
}

function rankScalarCandidate(
  key: string,
  candidate: ResumeImportFieldCandidate,
  scalarCandidates: Map<string, ResumeImportFieldCandidate>,
  {
    profile,
    searchPreferences,
    confirmedCandidateId,
  }: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    confirmedCandidateId: string | null;
  },
) {
  const existing = scalarCandidates.get(key);
  if (
    key === "search_preferences.compensation" ||
    key === "search_preferences.salaryCurrency"
  ) {
    if (candidate.id === confirmedCandidateId) {
      scalarCandidates.set(key, candidate);
      return;
    }
    if (existing?.id === confirmedCandidateId) return;
  }

  if (!existing) {
    scalarCandidates.set(key, candidate);
    return;
  }

  const preferNext = shouldPreferCandidateOverExistingValue(
    profile,
    searchPreferences,
    candidate,
  );
  const preferExisting = shouldPreferCandidateOverExistingValue(
    profile,
    searchPreferences,
    existing,
  );

  if (preferNext && !preferExisting) {
    scalarCandidates.set(key, candidate);
    return;
  }

  if (
    preferNext === preferExisting &&
    candidateScore(candidate) > candidateScore(existing)
  ) {
    scalarCandidates.set(key, candidate);
  }
}
