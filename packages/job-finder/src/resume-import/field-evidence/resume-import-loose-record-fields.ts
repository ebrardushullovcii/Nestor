import {
  type ResumeImportFieldCandidate,
  ResumeImportFieldCandidateSchema,
} from "@nestor/contracts";
import { isObject } from "../workflow/resume-import-common";
import { candidateOverallConfidence } from "../adjudication/resume-import-candidate-scoring";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { buildValuePreview } from "@nestor/ai-providers";

export const FOLDED_INTO_RECORD_REASON = "folded_into_record_candidate";

/** Keys that name the thing a record is about, per section. */
const LOOSE_RECORD_IDENTITY_KEYS: Readonly<Record<string, readonly string[]>> =
  {
    experience: [
      "companyName",
      "company",
      "employer",
      "organization",
      "title",
      "role",
      "position",
      "jobTitle",
    ],
    education: [
      "schoolName",
      "school",
      "institution",
      "institutionName",
      "university",
      "college",
      "degree",
      "qualification",
      "degreeName",
    ],
    certification: ["name", "title", "certification", "certificate"],
    project: ["name", "title"],
    language: ["language"],
    link: ["url"],
  };

const LOOSE_RECORD_SECTIONS = new Set(Object.keys(LOOSE_RECORD_IDENTITY_KEYS));

/** A role or degree is never one field; a link or a language can be. */
const LOOSE_RECORD_MINIMUM_FIELDS: Readonly<Record<string, number>> = {
  experience: 2,
  education: 2,
};

function isLooseRecordFieldCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    LOOSE_RECORD_SECTIONS.has(candidate.target.section) &&
    candidate.target.key !== "record" &&
    Boolean(candidate.target.recordId?.trim()) &&
    candidate.value !== null &&
    !isObject(candidate.value)
  );
}

function looseRecordLabel(
  section: string,
  value: Record<string, unknown>,
): string | null {
  const text = (keys: readonly string[]) =>
    keys
      .map((key) => value[key])
      .find(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
      ?.trim() ?? null;
  const parts =
    section === "experience"
      ? [
          text(["companyName", "company", "employer", "organization"]),
          text(["title", "role", "position", "jobTitle"]),
        ]
      : section === "education"
        ? [
            text(["schoolName", "school", "institution", "university"]),
            text(["degree", "qualification", "degreeName"]),
          ]
        : [text(LOOSE_RECORD_IDENTITY_KEYS[section] ?? [])];
  const label = parts.filter(Boolean).join(" — ");
  return label.length > 0 ? label : null;
}

/**
 * The model is asked for one object per role, but some runs return a role as
 * loose fields instead: experience.companyName, experience.title and so on,
 * sharing one recordId. Each loose field became its own required setup item
 * ("Confirm acme title"), none of them could be applied, and none matched the
 * saved role, so importing the same resume again asked the person to confirm
 * twenty-three values already on their profile. Loose fields from one source
 * that share a section and recordId are one record: fold them into it, so
 * the record is matched, merged or reviewed like any other. The loose fields
 * are kept, rejected with the fold as the reason.
 */
export function foldLooseRecordFieldCandidates(
  candidates: readonly ResumeImportFieldCandidate[],
): {
  candidates: ResumeImportFieldCandidate[];
  foldedAway: ResumeImportFieldCandidate[];
} {
  const groups = new Map<string, ResumeImportFieldCandidate[]>();
  const kept: ResumeImportFieldCandidate[] = [];

  for (const candidate of candidates) {
    if (!isLooseRecordFieldCandidate(candidate)) {
      kept.push(candidate);
      continue;
    }
    const groupKey = [
      candidate.runId,
      candidate.sourceKind,
      candidate.target.section,
      candidate.target.recordId?.trim(),
    ].join("|");
    groups.set(groupKey, [...(groups.get(groupKey) ?? []), candidate]);
  }

  const existingIds = new Set(candidates.map((candidate) => candidate.id));
  const folded: ResumeImportFieldCandidate[] = [];
  const foldedAway: ResumeImportFieldCandidate[] = [];

  for (const group of groups.values()) {
    const first = group[0];
    if (!first) {
      continue;
    }
    const section = first.target.section;
    const { value, ambiguous } = readLooseRecordFields(group);
    const hasIdentity = (LOOSE_RECORD_IDENTITY_KEYS[section] ?? []).some(
      (key) => {
        const entry = value[key];
        return typeof entry === "string" && entry.trim().length > 0;
      },
    );
    const fieldCount = Object.keys(value).length;
    if (
      ambiguous ||
      !hasIdentity ||
      fieldCount < (LOOSE_RECORD_MINIMUM_FIELDS[section] ?? 1)
    ) {
      kept.push(...group);
      continue;
    }

    const recordId = first.target.recordId?.trim() ?? "record";
    const foldedId =
      `${first.runId}_${first.sourceKind}_${section}_record_${recordId}_folded`
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "_");
    foldedAway.push(...group);
    // The second reconciliation pass sees the record the first pass made.
    if (existingIds.has(foldedId)) {
      continue;
    }
    existingIds.add(foldedId);
    const lowest = group.reduce((current, candidate) =>
      candidateOverallConfidence(candidate) <
      candidateOverallConfidence(current)
        ? candidate
        : current,
    );
    const evidenceText = uniqueStrings(
      group.flatMap((candidate) =>
        candidate.evidenceText ? [candidate.evidenceText] : [],
      ),
    ).join(" | ");
    folded.push(
      ResumeImportFieldCandidateSchema.parse({
        id: foldedId,
        runId: first.runId,
        target: { section, key: "record", recordId },
        label: looseRecordLabel(section, value) ?? first.label,
        sourceKind: first.sourceKind,
        value,
        normalizedValue: null,
        valuePreview: buildValuePreview(value),
        evidenceText: evidenceText.length > 0 ? evidenceText : null,
        sourceBlockIds: uniqueStrings(
          group.flatMap((candidate) => candidate.sourceBlockIds),
        ),
        confidence: Math.min(...group.map((candidate) => candidate.confidence)),
        confidenceBreakdown: lowest.confidenceBreakdown ?? null,
        notes: uniqueStrings([
          ...group.flatMap((candidate) => candidate.notes),
          "Read as separate fields; combined into one record.",
        ]),
        alternatives: [],
        conflictChoices: [],
        visualEvidence: group.flatMap(
          (candidate) => candidate.visualEvidence ?? [],
        ),
        resolution: "needs_review",
        resolutionReason: null,
        createdAt: first.createdAt,
        resolvedAt: null,
      }),
    );
  }

  return { candidates: [...kept, ...folded], foldedAway };
}

function readLooseRecordFields(group: readonly ResumeImportFieldCandidate[]) {
  const value: Record<string, ResumeImportFieldCandidate["value"]> = {};
  let ambiguous = false;
  for (const candidate of group) {
    const key = candidate.target.key;
    const previous = value[key];
    if (
      previous !== undefined &&
      JSON.stringify(previous) !== JSON.stringify(candidate.value)
    ) {
      ambiguous = true;
      break;
    }
    value[key] = candidate.value;
  }
  return { value, ambiguous };
}
