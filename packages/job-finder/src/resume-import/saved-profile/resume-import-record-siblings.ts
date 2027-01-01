import {
  type ResumeImportFieldCandidate,
  ResumeImportFieldCandidateSchema,
} from "@nestor/contracts";
import {
  isObject,
  areEquivalentRecordCandidates,
} from "../workflow/resume-import-common";
import { buildValuePreview } from "@nestor/ai-providers";
import {
  uniqueStrings,
  normalizeText,
} from "../../shared/job-finder-text-and-ids";
import {
  recordFieldText,
  isRecordTarget,
} from "../adjudication/resume-import-candidate-targets";
import { hasSufficientEvidence } from "../adjudication/resume-import-candidate-scoring";

/**
 * Two extractions of the same record rarely agree on which fields they
 * filled: the model reads the summary and dates, the text reader finds the
 * employer line. The winner keeps its own values and takes what it lacks
 * from its siblings, so applying one record never drops the company name
 * only the other copy knew.
 */
const RECORD_FILLABLE_FIELDS = new Set([
  "companyName",
  "companyUrl",
  "location",
  "employmentType",
  "workMode",
  "startDate",
  "endDate",
  "schoolName",
  "degree",
  "fieldOfStudy",
  "url",
  "label",
  "language",
  "proficiency",
  "name",
  "projectType",
  "role",
  "issuer",
  "issueDate",
  "expiryDate",
  "credentialUrl",
  "achievements",
  "skills",
  "isCurrent",
  "experienceId",
  "employerName",
  "roleTitle",
  "roleFamilies",
  "projectIds",
  "linkIds",
  "heroMetric",
]);

export function enrichRecordCandidateFromSiblings(
  winner: ResumeImportFieldCandidate,
  siblings: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate {
  if (!isObject(winner.value) || siblings.length === 0) {
    return winner;
  }
  const state: RecordEnrichment = {
    merged: { ...winner.value },
    changed: false,
    keepEmployerEmpty: false,
  };

  preserveUnsplitEmployer(winner, siblings, state);

  for (const sibling of siblings) {
    if (!isObject(sibling.value)) {
      continue;
    }
    for (const [key, siblingValue] of Object.entries(sibling.value)) {
      fillSiblingValue(key, siblingValue, state);
    }
  }
  if (!state.changed) {
    return winner;
  }
  return ResumeImportFieldCandidateSchema.parse({
    ...winner,
    value: state.merged,
    valuePreview: buildValuePreview(state.merged),
    // Revalidation must see the evidence for the fields borrowed from the
    // other reading, even when the school/year-only reading ranked first.
    ...(winner.target.section === "education"
      ? {
          evidenceText:
            uniqueStrings(
              [winner, ...siblings].flatMap((candidate) =>
                candidate.evidenceText ? [candidate.evidenceText] : [],
              ),
            ).join("\n") || null,
          sourceBlockIds: uniqueStrings(
            [winner, ...siblings].flatMap(
              (candidate) => candidate.sourceBlockIds,
            ),
          ),
        }
      : {}),
  });
}

// One branch can leave the issuer in a certificate's name while another
// separates the same source fields. Match the exact name-plus-issuer pair;
// a dash alone is not a reason to split a qualification level.
export function normalizeCertificationNamesFromSiblings(
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  return candidates.map((candidate) => {
    if (
      candidate.target.section !== "certification" ||
      !isObject(candidate.value)
    )
      return candidate;
    const name = recordFieldText(candidate.value, "name");
    const sibling = candidates.find((other) => {
      if (
        other.id === candidate.id ||
        other.target.section !== "certification" ||
        !isObject(other.value)
      )
        return false;
      const otherName = recordFieldText(other.value, "name");
      const issuer = recordFieldText(other.value, "issuer");
      return (
        otherName.length > 0 &&
        issuer.length > 0 &&
        name === `${otherName} ${issuer}`
      );
    });
    if (!sibling || !isObject(sibling.value)) return candidate;
    const value = {
      ...candidate.value,
      name: sibling.value.name ?? null,
      issuer: candidate.value.issuer ?? sibling.value.issuer ?? null,
    };
    return {
      ...candidate,
      value,
      normalizedValue: value,
      valuePreview: buildValuePreview(value),
    };
  });
}

export function isSchoolOnlyEducationCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.target.section === "education" &&
    isObject(candidate.value) &&
    recordFieldText(candidate.value, "schoolName").length > 0 &&
    [
      "degree",
      "fieldOfStudy",
      "startDate",
      "endDate",
      "summary",
      "location",
    ].every((key) => recordFieldText(candidate.value, key).length === 0)
  );
}

export function isRedundantUnstructuredRecordCandidate(
  candidate: ResumeImportFieldCandidate,
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  if (!isRecordTarget(candidate)) return false;
  if (isSchoolOnlyEducationCandidate(candidate)) {
    const school = recordFieldText(candidate.value, "schoolName");
    const complete = candidates.filter(
      (other) =>
        other.id !== candidate.id &&
        other.target.section === "education" &&
        !isSchoolOnlyEducationCandidate(other) &&
        recordFieldText(other.value, "schoolName") === school,
    );
    return (
      complete.length > 0 &&
      complete.every(
        (other) =>
          complete[0] !== undefined &&
          areEquivalentRecordCandidates(complete[0], other),
      )
    );
  }
  if (
    isObject(candidate.value) &&
    ["project", "certification"].includes(candidate.target.section)
  ) {
    const name = recordFieldText(candidate.value, "name");
    const containedNames = new Set(
      candidates.flatMap((other) => {
        const otherName = recordFieldText(other.value, "name");
        return other.id !== candidate.id &&
          other.target.section === candidate.target.section &&
          otherName.length > 3 &&
          name !== otherName &&
          name.includes(otherName)
          ? [otherName]
          : [];
      }),
    );
    return containedNames.size >= 2;
  }
  if (typeof candidate.value !== "string") return false;

  const evidence = normalizeText(candidate.value);
  if (!evidence) {
    return false;
  }

  const structured = candidates.filter(
    (other) =>
      other.id !== candidate.id &&
      other.target.section === candidate.target.section &&
      other.target.key === candidate.target.key &&
      isObject(other.value) &&
      hasSufficientEvidence(other),
  );
  if (
    structured.some(
      (other) => normalizeText(other.evidenceText ?? "") === evidence,
    )
  )
    return true;
  const names = new Set(
    structured.flatMap((other) => {
      const name = recordFieldText(
        other.value,
        candidate.target.section === "education" ? "schoolName" : "name",
      );
      return name.length > 3 && evidence.includes(name) ? [name] : [];
    }),
  );
  return (
    ["project", "certification", "education"].includes(
      candidate.target.section,
    ) &&
    (names.size >= 2 || names.has(evidence))
  );
}

type RecordEnrichment = {
  merged: Record<string, unknown>;
  changed: boolean;
  keepEmployerEmpty: boolean;
};

function preserveUnsplitEmployer(
  winner: ResumeImportFieldCandidate,
  siblings: readonly ResumeImportFieldCandidate[],
  state: RecordEnrichment,
) {
  if (winner.target.section === "experience") {
    const winnerCompany = recordFieldText(winner.value, "companyName");
    const winnerTitle = recordFieldText(winner.value, "title");
    for (const sibling of siblings) {
      if (!isObject(sibling.value)) {
        continue;
      }
      const siblingCompany = recordFieldText(sibling.value, "companyName");
      const siblingTitle = recordFieldText(sibling.value, "title");
      if (
        winnerCompany &&
        winnerTitle &&
        !siblingCompany &&
        siblingTitle === `${winnerCompany} ${winnerTitle}`
      ) {
        state.merged.companyName = null;
        state.merged.title = sibling.value.title;
        state.keepEmployerEmpty = true;
        state.changed = true;
        break;
      }
      if (
        !winnerCompany &&
        winnerTitle &&
        siblingCompany &&
        siblingTitle &&
        winnerTitle === `${siblingCompany} ${siblingTitle}`
      ) {
        state.keepEmployerEmpty = true;
      }
    }
  }
}

function fillSiblingValue(
  key: string,
  siblingValue: unknown,
  state: RecordEnrichment,
) {
  // Prose (summary, notes) is never borrowed: the text reader's version
  // is the raw paragraph, often first person or a bare location line.
  if (!RECORD_FILLABLE_FIELDS.has(key)) {
    return;
  }
  if (key === "companyName" && state.keepEmployerEmpty) {
    return;
  }
  // An open end and a dated end are alternative readings of one
  // fact. Never borrow one half from a sibling with the other reading.
  if (
    (key === "endDate" && state.merged.isCurrent) ||
    (key === "isCurrent" && state.merged.endDate)
  )
    return;
  const current = state.merged[key];
  if (Array.isArray(current) && Array.isArray(siblingValue)) {
    mergeSiblingList(key, current, siblingValue, state);
    return;
  }
  const currentEmpty =
    current === null ||
    current === undefined ||
    current === false ||
    (typeof current === "string" && current.trim().length === 0);
  const siblingFilled =
    siblingValue !== null &&
    siblingValue !== undefined &&
    siblingValue !== false &&
    !(typeof siblingValue === "string" && siblingValue.trim().length === 0);
  // Only gaps are filled. A sibling's longer summary is not better: the
  // text reader's version is often the raw first-person paragraph.
  if (currentEmpty && siblingFilled) {
    state.merged[key] = siblingValue;
    state.changed = true;
  }
}

function mergeSiblingList(
  key: string,
  current: unknown[],
  siblingValue: unknown[],
  state: RecordEnrichment,
) {
  const stringValues = [
    ...current.filter((entry): entry is string => typeof entry === "string"),
    ...siblingValue.filter(
      (entry): entry is string => typeof entry === "string",
    ),
  ];
  const union =
    key === "projectIds" || key === "linkIds"
      ? [...new Set(stringValues.map((entry) => entry.trim()).filter(Boolean))]
      : uniqueStrings(stringValues);
  if (
    union.length !== current.length ||
    union.some((item, index) => item !== current[index])
  ) {
    state.merged[key] = union;
    state.changed = true;
  }
}
