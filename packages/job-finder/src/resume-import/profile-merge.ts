import {
  followPrimaryContacts,
  normalizePublicLinkUrl,
} from "@nestor/contracts";
import type { ResumeProfileExtraction } from "@nestor/ai-providers";
import {
  CandidateProfileSchema,
  type CandidateProfile,
} from "@nestor/contracts";
import { areEquivalentCertificationReadings } from "./record-identity/resume-record-identity";

import { uniqueStrings } from "../shared/job-finder-text-and-ids";
import {
  normalizeRecordKey,
  uniqueRecordId,
  buildExtractionId,
  safeStringArray,
} from "./record-identity/profile-record-merge-identity";
export { buildExtractionId } from "./record-identity/profile-record-merge-identity";
export { parseLocationParts } from "./saved-profile/profile-import-location";
export { mergeExperienceRecords } from "./record-identity/profile-career-record-merge";
export { mergeEducationRecords } from "./record-identity/profile-career-record-merge";

export function normalizeProfileBeforeSave(
  currentProfile: CandidateProfile,
  proposedProfile: CandidateProfile,
): CandidateProfile {
  const nextProfile = followPrimaryContacts(currentProfile, proposedProfile);
  const resumeChanged =
    currentProfile.baseResume.id !== nextProfile.baseResume.id ||
    currentProfile.baseResume.storagePath !==
      nextProfile.baseResume.storagePath ||
    currentProfile.baseResume.textContent !==
      nextProfile.baseResume.textContent;

  if (!resumeChanged) {
    return CandidateProfileSchema.parse(nextProfile);
  }

  const nextResumeText = nextProfile.baseResume.textContent;

  return CandidateProfileSchema.parse({
    ...nextProfile,
    baseResume: {
      ...nextProfile.baseResume,
      textUpdatedAt: nextResumeText ? new Date().toISOString() : null,
      extractionStatus: nextResumeText ? "not_started" : "needs_text",
      lastAnalyzedAt: null,
      analysisWarnings: [],
    },
  });
}

function toValidUrlOrNull(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(normalizePublicLinkUrl(value)).toString();
  } catch {
    return null;
  }
}

/**
 * The saved record an imported one updates: an exact match first; failing
 * that, the one record with the same name, when exactly one not already
 * matched in this import has it. Taking the first same-name card overwrote
 * a 2019 certificate with the 2022 one saved beside it.
 */
function findMatchingRecordIndex<T>(
  records: readonly T[],
  claimed: ReadonlySet<number>,
  isExactMatch: (record: T) => boolean,
  hasSameName: (record: T) => boolean,
): number {
  const exactIndex = records.findIndex(isExactMatch);
  if (exactIndex !== -1) {
    return exactIndex;
  }
  const sameName = records.flatMap((record, index) =>
    !claimed.has(index) && hasSameName(record) ? [index] : [],
  );
  return sameName.length === 1 ? (sameName[0] ?? -1) : -1;
}

/**
 * The import reads certificates; it never takes away the ones the person
 * already has. A second import used to replace the whole list with the
 * resume's, so a certificate added in Profile or by the Assistant vanished.
 * A reading that matches a saved certificate updates it; a new one is added.
 */
export function mergeCertificationRecords(
  existing: CandidateProfile["certifications"],
  extracted: ResumeProfileExtraction["certifications"],
): CandidateProfile["certifications"] {
  const next = [...existing];
  const claimed = new Set<number>();
  extracted.forEach((entry, index) => {
    const fullKey = normalizeRecordKey([
      entry.name,
      entry.issuer,
      entry.issueDate,
    ]);
    const nameKey = normalizeRecordKey([entry.name]);
    const matchIndex = findMatchingRecordIndex(
      next,
      claimed,
      (saved) =>
        normalizeRecordKey([saved.name, saved.issuer, saved.issueDate]) ===
        fullKey,
      (saved) =>
        nameKey.length > 0 &&
        (normalizeRecordKey([saved.name]) === nameKey ||
          areEquivalentCertificationReadings(saved, entry)),
    );
    const match = matchIndex === -1 ? null : (next[matchIndex] ?? null);
    const name = entry.name ?? match?.name ?? null;
    const record = {
      id:
        match?.id ??
        uniqueRecordId(
          next,
          buildExtractionId("certification", index, [
            entry.name,
            entry.issuer,
            entry.issueDate,
          ]),
        ),
      name,
      ...mergeCertificationFields(entry, match),
      isDraft: !name,
    };
    if (matchIndex === -1) {
      claimed.add(next.length);
      next.push(record);
    } else {
      claimed.add(matchIndex);
      next.splice(matchIndex, 1, record);
    }
  });
  return next;
}

/** Additive, like certificates: an import never drops a saved link. */
export function mergeLinkRecords(
  existing: CandidateProfile["links"],
  extracted: ResumeProfileExtraction["links"],
): CandidateProfile["links"] {
  const next = [...existing];
  extracted.forEach((entry, index) => {
    const url = toValidUrlOrNull(entry.url);

    if (!url) {
      return;
    }

    const key = normalizeRecordKey([url]);
    const matchIndex = next.findIndex(
      (saved) => normalizeRecordKey([saved.url]) === key,
    );
    const match = matchIndex === -1 ? null : (next[matchIndex] ?? null);
    const label = entry.label ?? match?.label ?? null;
    const record = {
      id:
        match?.id ??
        uniqueRecordId(
          next,
          buildExtractionId("link", index, [entry.label, url]),
        ),
      label,
      url,
      kind: entry.kind ?? match?.kind ?? null,
      isDraft: !label || !url,
    };
    if (matchIndex === -1) {
      next.push(record);
    } else {
      next.splice(matchIndex, 1, record);
    }
  });

  return next;
}

/** Additive, like certificates: an import never drops a saved project. */
export function mergeProjectRecords(
  existing: CandidateProfile["projects"],
  extracted: ResumeProfileExtraction["projects"],
): CandidateProfile["projects"] {
  const next = [...existing];
  const claimed = new Set<number>();
  extracted.forEach((entry, index) => {
    if (!entry.name) {
      return;
    }

    const key = normalizeRecordKey([entry.name, entry.role]);
    const nameKey = normalizeRecordKey([entry.name]);
    const matchIndex = findMatchingRecordIndex(
      next,
      claimed,
      (saved) => normalizeRecordKey([saved.name, saved.role]) === key,
      (saved) => normalizeRecordKey([saved.name]) === nameKey,
    );
    const match = matchIndex === -1 ? null : (next[matchIndex] ?? null);
    const record = {
      id:
        match?.id ??
        uniqueRecordId(
          next,
          buildExtractionId("project", index, [entry.name, entry.role]),
        ),
      name: entry.name,
      ...mergeProjectFields(entry, match),
    };
    if (matchIndex === -1) {
      claimed.add(next.length);
      next.push(record);
    } else {
      claimed.add(matchIndex);
      next.splice(matchIndex, 1, record);
    }
  });

  return next;
}

/** Additive, like certificates: an import never drops a saved language. */
export function mergeLanguageRecords(
  existing: CandidateProfile["spokenLanguages"],
  extracted: ResumeProfileExtraction["spokenLanguages"],
  confirmedInterviewPreference?: { language: string; value: boolean },
): CandidateProfile["spokenLanguages"] {
  const confirmedKey = confirmedInterviewPreference
    ? normalizeRecordKey([confirmedInterviewPreference.language])
    : null;
  const next = [...existing];
  extracted.forEach((entry, index) => {
    if (!entry.language) {
      return;
    }

    const key = normalizeRecordKey([entry.language]);
    const matchIndex = next.findIndex(
      (saved) => normalizeRecordKey([saved.language]) === key,
    );
    const match = matchIndex === -1 ? null : (next[matchIndex] ?? null);
    const record = {
      id:
        match?.id ??
        uniqueRecordId(
          next,
          buildExtractionId("language", index, [entry.language]),
        ),
      language: entry.language,
      proficiency: entry.proficiency ?? match?.proficiency ?? null,
      interviewPreference:
        confirmedInterviewPreference && key === confirmedKey
          ? confirmedInterviewPreference.value
          : entry.interviewPreference || (match?.interviewPreference ?? false),
      notes: entry.notes ?? match?.notes ?? null,
    };
    if (matchIndex === -1) {
      next.push(record);
    } else {
      next.splice(matchIndex, 1, record);
    }
  });

  return next;
}

function mergeCertificationFields(
  entry: ResumeProfileExtraction["certifications"][number],
  match: CandidateProfile["certifications"][number] | null,
) {
  return {
    issuer: entry.issuer ?? match?.issuer ?? null,
    issueDate: entry.issueDate ?? match?.issueDate ?? null,
    expiryDate: entry.expiryDate ?? match?.expiryDate ?? null,
    credentialUrl:
      toValidUrlOrNull(entry.credentialUrl) ?? match?.credentialUrl ?? null,
  };
}

function mergeProjectFields(
  entry: ResumeProfileExtraction["projects"][number],
  match: CandidateProfile["projects"][number] | null,
) {
  return {
    projectType: entry.projectType ?? match?.projectType ?? null,
    summary: entry.summary ?? match?.summary ?? null,
    role: entry.role ?? match?.role ?? null,
    skills: uniqueStrings([
      ...safeStringArray(match?.skills),
      ...safeStringArray(entry.skills),
    ]),
    outcome: entry.outcome ?? match?.outcome ?? null,
    ...mergeProjectLinks(entry, match),
  };
}

function mergeProjectLinks(
  entry: ResumeProfileExtraction["projects"][number],
  match: CandidateProfile["projects"][number] | null,
) {
  return {
    projectUrl: entry.projectUrl ?? match?.projectUrl ?? null,
    repositoryUrl: entry.repositoryUrl ?? match?.repositoryUrl ?? null,
    caseStudyUrl: entry.caseStudyUrl ?? match?.caseStudyUrl ?? null,
  };
}
