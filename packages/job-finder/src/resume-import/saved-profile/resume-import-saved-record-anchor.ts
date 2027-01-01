import type {
  CandidateProfile,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";

import { isObject, sameProofPoint } from "../workflow/resume-import-common";
import {
  areEquivalentCertificationReadings,
  areEquivalentEducationRecords,
  areEquivalentExperienceRecords,
} from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

type SavedRecord = { id: string } & Record<string, unknown>;

function savedRecordsForSection(
  profile: CandidateProfile,
  section: ResumeImportFieldCandidate["target"]["section"],
): readonly SavedRecord[] | null {
  switch (section) {
    case "experience":
      return profile.experiences as unknown as readonly SavedRecord[];
    case "education":
      return profile.education as unknown as readonly SavedRecord[];
    case "certification":
      return profile.certifications as unknown as readonly SavedRecord[];
    case "project":
      return profile.projects as unknown as readonly SavedRecord[];
    case "link":
      return profile.links as unknown as readonly SavedRecord[];
    case "language":
      return profile.spokenLanguages as unknown as readonly SavedRecord[];
    case "proof_point":
      return profile.proofBank as unknown as readonly SavedRecord[];
    default:
      return null;
  }
}

function sameText(left: unknown, right: unknown): boolean {
  const leftText = typeof left === "string" ? normalizeText(left) : "";
  return (
    leftText.length > 0 &&
    typeof right === "string" &&
    leftText === normalizeText(right)
  );
}

function sameUrl(left: unknown, right: unknown): boolean {
  const comparable = (value: unknown) =>
    typeof value === "string"
      ? value
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//u, "")
          .replace(/^www\./u, "")
          .replace(/\/+$/u, "")
      : "";
  const leftUrl = comparable(left);
  return leftUrl.length > 0 && leftUrl === comparable(right);
}

/**
 * The same identity rules the import's merge step uses to decide which saved
 * record a reading updates, so the review card names the record that
 * Confirm will actually change.
 */
function isSameSavedRecord(
  profile: CandidateProfile,
  section: ResumeImportFieldCandidate["target"]["section"],
  saved: SavedRecord,
  incoming: Record<string, unknown>,
): boolean {
  switch (section) {
    case "experience":
      return areEquivalentExperienceRecords(saved, incoming);
    case "education":
      return areEquivalentEducationRecords(saved, incoming);
    case "certification":
      return (
        sameText(saved.name, incoming.name) ||
        areEquivalentCertificationReadings(saved, incoming)
      );
    case "project":
      return sameText(saved.name, incoming.name);
    case "link":
      return sameUrl(saved.url, incoming.url);
    case "language":
      return sameText(saved.language, incoming.language);
    case "proof_point":
      return sameProofPoint(saved, incoming, profile.experiences);
    default:
      return false;
  }
}

function isRecordCandidate(candidate: ResumeImportFieldCandidate): boolean {
  return candidate.target.key === "record" && isObject(candidate.value);
}

/**
 * A model reading a resume again does not always keep a saved record's id:
 * it can number entries afresh ("education_3") although the entry is the
 * one already saved. The merge step still updates the saved record, but the
 * suggestion kept the fresh id, so setup showed it as an unsaved entry
 * beside the saved record's own suggestion from an earlier import.
 *
 * A record reading whose id names no saved record takes the saved record's
 * id when exactly one saved record is that same entry and no other reading
 * in the import already names or claims it. Ids the model chose from the
 * saved profile are kept as written, and distinct entries stay distinct.
 */
export function anchorImportedRecordsToSavedRecords(
  profile: CandidateProfile,
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const proposals = new Map<string, string>();
  const claimsBySection = new Map<string, Map<string, number>>();
  const explicitBySection = new Map<string, Set<string>>();

  collectExplicitRecordClaims(profile, candidates, explicitBySection);

  for (const candidate of candidates) {
    if (!isRecordCandidate(candidate) || !isObject(candidate.value)) {
      continue;
    }
    const section = candidate.target.section;
    const records = savedRecordsForSection(profile, section);
    const recordId = candidate.target.recordId;
    if (
      !records ||
      records.length === 0 ||
      (recordId && records.some((saved) => saved.id === recordId))
    ) {
      continue;
    }
    const explicit = explicitBySection.get(section);
    const incoming = candidate.value;
    const matches = records.filter(
      (saved) =>
        !explicit?.has(saved.id) &&
        isSameSavedRecord(profile, section, saved, incoming),
    );
    const match = matches.length === 1 ? matches[0] : undefined;
    if (!match) {
      continue;
    }
    proposals.set(candidate.id, match.id);
    if (candidate.resolution !== "rejected") {
      const claims = claimsBySection.get(section) ?? new Map<string, number>();
      claims.set(match.id, (claims.get(match.id) ?? 0) + 1);
      claimsBySection.set(section, claims);
    }
  }

  if (proposals.size === 0) {
    return [...candidates];
  }

  return candidates.map((candidate) => {
    const savedId = proposals.get(candidate.id);
    if (!savedId) {
      return candidate;
    }
    // Two open readings that both look like one saved record are not
    // resolved by picking one of them; each keeps its own id.
    if (
      candidate.resolution !== "rejected" &&
      (claimsBySection.get(candidate.target.section)?.get(savedId) ?? 0) > 1
    ) {
      return candidate;
    }
    return {
      ...candidate,
      target: { ...candidate.target, recordId: savedId },
    };
  });
}

function collectExplicitRecordClaims(
  profile: CandidateProfile,
  candidates: readonly ResumeImportFieldCandidate[],
  explicitBySection: Map<string, Set<string>>,
) {
  for (const candidate of candidates) {
    if (!isRecordCandidate(candidate) || candidate.resolution === "rejected") {
      continue;
    }
    const records = savedRecordsForSection(profile, candidate.target.section);
    const recordId = candidate.target.recordId;
    if (records && recordId && records.some((saved) => saved.id === recordId)) {
      const explicit =
        explicitBySection.get(candidate.target.section) ?? new Set<string>();
      explicit.add(recordId);
      explicitBySection.set(candidate.target.section, explicit);
    }
  }
}
